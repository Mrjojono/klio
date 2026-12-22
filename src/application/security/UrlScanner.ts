import { randomUUID } from "node:crypto";
import type { ChainHop, ScanTrigger, UrlScan } from "../../domain/entities/Security";
import type { IScanRepository } from "../../domain/repositories";
import { analyzeUrl } from "../../domain/security/lookalike";
import { assessRisk, dedupeSignals, type RiskThresholds, type Signal } from "../../domain/security/risk";
import { canonicalUrl, hostMatches, hostOfUrl, icannDomain, urlHash } from "../../domain/security/urls";
import type {
    IDomainAgeLookup,
    IRedirectResolver,
    IScreenshotter,
    IThreatSource,
    Logger,
    RedirectChain,
} from "../../domain/services";
import { isShortenerHost } from "../../shared/shorteners";
import type { DetectionRules } from "../../domain/security/rules";
import type { AuditLog } from "../audit/AuditLog";

export type ScanConfig = {
    ownHost: string;
    protectedDomains: string[];
    /** Règles communes en vigueur (ADR-010) : relues à chaque analyse, modifiables à chaud. */
    rules: () => DetectionRules;
    allowlist: string[];
    blocklist: string[];
    thresholds: RiskThresholds;
    resolveRedirects: "always" | "shorteners" | "never";
    cacheTtlMs: number;
    failMode: "open" | "warn";
};

export type ScanOptions = {
    trigger: ScanTrigger;
    /** Budget total. Les vérifications non terminées sont listées dans `incomplete`. */
    timeoutMs: number;
    /** Réutiliser un verdict récent (SCAN_CACHE_TTL). */
    useCache: boolean;
    /** `always` : suivre les redirections même hors raccourcisseurs (vérificateur explicite). */
    resolveRedirects?: "always" | "policy";
    screenshot?: boolean;
};

export type UrlAssessor = { scan(url: string, options: ScanOptions): Promise<UrlScan> };

const MAX_HOPS = 8;
const DAY_MS = 86_400_000;

class Deadline {
    readonly incomplete = new Set<string>();
    private readonly end: number;

    constructor(ms: number) {
        this.end = Date.now() + ms;
    }

    get remaining(): number {
        return Math.max(0, this.end - Date.now());
    }

    /** Résout `fallback` si la tâche échoue ou dépasse le budget, et note son nom. */
    async run<T>(name: string, task: () => Promise<T>, fallback: T, logger: Logger): Promise<T> {
        const remaining = this.remaining;
        if (remaining <= 0) {
            this.incomplete.add(name);
            return fallback;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<T>((resolve) => {
            timer = setTimeout(() => {
                this.incomplete.add(name);
                resolve(fallback);
            }, remaining);
        });
        try {
            return await Promise.race([
                task().catch((err: unknown) => {
                    logger.warn({ err: err instanceof Error ? err.message : err, check: name }, "security check failed");
                    this.incomplete.add(name);
                    return fallback;
                }),
                timeout,
            ]);
        } finally {
            clearTimeout(timer);
        }
    }
}

/**
 * Analyse une URL : flux de menaces, imitation de domaine, âge du domaine, chaîne de
 * redirections. Le résultat est enregistré et sert de cache de verdict.
 */
export class UrlScanner implements UrlAssessor {
    constructor(
        private readonly sources: IThreatSource[],
        private readonly redirects: IRedirectResolver,
        private readonly domainAge: IDomainAgeLookup | null,
        private readonly screenshots: IScreenshotter | null,
        private readonly scans: IScanRepository,
        private readonly config: ScanConfig,
        private readonly logger: Logger,
        private readonly audit: AuditLog | null = null,
    ) {}

    async scan(rawUrl: string, options: ScanOptions): Promise<UrlScan> {
        const started = Date.now();
        const url = canonicalUrl(rawUrl);
        const hash = urlHash(url);

        if (options.useCache && this.config.cacheTtlMs > 0) {
            const cached = await this.scans.findLatest(hash, new Date(started - this.config.cacheTtlMs));
            if (cached && (!options.screenshot || cached.hasScreenshot)) return cached;
        }

        const deadline = new Deadline(options.timeoutMs);
        const host = hostOfUrl(url) ?? "";

        let chain: RedirectChain = { hops: [{ url, status: null }], finalUrl: url, internal: false, error: null };
        if (host !== this.config.ownHost && this.shouldResolve(url, options)) {
            // Au plus la moitié du budget pour les redirections : le reste pour les sources.
            const budget = Math.max(200, Math.floor(deadline.remaining / 2));
            chain = await deadline.run(
                "redirects",
                () => this.redirects.resolve(url, { maxHops: MAX_HOPS, timeoutMs: budget }),
                chain,
                this.logger,
            );
        }

        const urls = [...new Set([url, ...chain.hops.map((h) => h.url), chain.finalUrl])].filter(
            (u) => hostOfUrl(u) !== this.config.ownHost,
        );
        const signals = urls.length ? await this.collectSignals(urls, deadline, chain) : [];

        const assessed = assessRisk(signals, this.config.thresholds);
        let verdict = assessed.verdict;
        const incomplete = [...deadline.incomplete].sort();
        if (incomplete.length && verdict === "ALLOW" && this.config.failMode === "warn") {
            signals.push({
                source: "klio",
                code: "scan_incomplete",
                score: 0,
                detail: `checks not completed: ${incomplete.join(", ")}`,
            });
            verdict = "WARN";
        }

        // Les captures ont leur propre délai (Gotenberg) : hors budget, jamais au clic.
        let screenshot: Uint8Array | null = null;
        if (options.screenshot && this.screenshots && !chain.internal && urls.length) {
            screenshot = await this.screenshots
                .capture(chain.finalUrl)
                .catch((err: unknown) => {
                    this.logger.warn({ err: err instanceof Error ? err.message : err }, "screenshot failed");
                    return null;
                });
        }

        const saved = await this.scans.create(
            {
                id: randomUUID(),
                url,
                urlHash: hash,
                finalUrl: chain.finalUrl,
                chain: chain.hops as ChainHop[],
                signals,
                score: assessed.score,
                verdict,
                incomplete,
                trigger: options.trigger,
                durationMs: Date.now() - started,
            },
            screenshot,
        );
        await this.audit?.record(
            "scan.completed",
            { type: "scan", id: saved.id, workspaceId: null },
            {
                url: saved.url,
                finalUrl: saved.finalUrl,
                verdict: saved.verdict,
                score: saved.score,
                signals: saved.signals.map((s) => ({ source: s.source, code: s.code, score: s.score, critical: s.critical ?? false })),
                incomplete: saved.incomplete,
                trigger: saved.trigger,
            },
            saved.createdAt,
        );
        return saved;
    }

    private shouldResolve(url: string, options: ScanOptions): boolean {
        if (options.resolveRedirects === "always") return true;
        if (this.config.resolveRedirects === "always") return true;
        if (this.config.resolveRedirects === "never") return false;
        const host = hostOfUrl(url);
        return host != null && isShortenerHost(host, this.config.rules().shorteners);
    }

    private async collectSignals(urls: string[], deadline: Deadline, chain: RedirectChain): Promise<Signal[]> {
        const signals: Signal[] = [];
        const hosts = [...new Set(urls.map((u) => hostOfUrl(u)).filter((h): h is string => Boolean(h)))];
        const trusted = (host: string) => this.config.allowlist.some((d) => hostMatches(host, d));

        for (const host of hosts) {
            const blocked = this.config.blocklist.find((d) => hostMatches(host, d));
            if (blocked) {
                signals.push({ source: "blocklist", code: "blocklisted", score: 100, critical: true, detail: blocked });
            }
        }

        const sourceChecks = this.sources.map((source) =>
            deadline.run(source.name, () => source.check(urls), [], this.logger),
        );

        const ageChecks: Promise<Signal | null>[] = [];
        if (this.domainAge) {
            const domains = [
                ...new Set(
                    hosts
                        .filter((h) => !trusted(h))
                        .map(icannDomain)
                        .filter((d): d is string => Boolean(d)),
                ),
            ].slice(0, 3);
            for (const domain of domains) {
                ageChecks.push(
                    deadline.run("domain_age", () => this.domainAge!.registeredAt(domain), null, this.logger).then((at) =>
                        ageSignal(domain, at, this.config.rules()),
                    ),
                );
            }
        }

        for (const url of urls) {
            const host = hostOfUrl(url);
            if (host && !trusted(host)) signals.push(...analyzeUrl(url, this.config.protectedDomains, this.config.rules()));
        }

        const { scores, limits, shorteners } = this.config.rules();
        if (chain.hops.length > limits.longRedirectChainHops) {
            signals.push({
                source: "redirects",
                code: "long_redirect_chain",
                score: scores.long_redirect_chain,
                detail: `${chain.hops.length - 1} redirections`,
            });
        }
        const first = hostOfUrl(chain.hops[0]!.url);
        const last = hostOfUrl(chain.finalUrl);
        if (first && last && isShortenerHost(first, shorteners) && chain.hops.length > 1 && isShortenerHost(last, shorteners)) {
            signals.push({ source: "redirects", code: "nested_shortener", score: scores.nested_shortener, detail: "shortener inside a shortener" });
        }
        if (chain.internal && chain.hops.length > 1) {
            signals.push({
                source: "redirects",
                code: "redirect_to_internal",
                score: scores.redirect_to_internal,
                detail: "an external site redirects to the internal network",
            });
        }

        for (const matches of await Promise.all(sourceChecks)) {
            for (const m of matches) {
                signals.push({ source: m.source, code: m.code, score: m.score, critical: m.critical, detail: m.detail });
            }
        }
        for (const signal of await Promise.all(ageChecks)) if (signal) signals.push(signal);

        return dedupeSignals(signals);
    }
}

function ageSignal(domain: string, registeredAt: Date | null, rules: DetectionRules): Signal | null {
    if (!registeredAt) return null;
    const days = Math.floor((Date.now() - registeredAt.getTime()) / DAY_MS);
    const detail = `${domain} registered ${days} days ago`;
    if (days < rules.limits.veryNewDomainDays) return { source: "domain_age", code: "very_new_domain", score: rules.scores.very_new_domain, detail };
    if (days < rules.limits.newDomainDays) return { source: "domain_age", code: "new_domain", score: rules.scores.new_domain, detail };
    return null;
}
