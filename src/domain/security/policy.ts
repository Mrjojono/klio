import { analyzeHost } from "./lookalike";
import type { DetectionRules } from "./rules";
import { assessRisk, dedupeSignals, type RiskThresholds, type Signal, type Verdict } from "./risk";
import { hostOfUrl } from "./urls";

/**
 * Niveau de protection des destinations (ADR-007), par workspace avec surcharge par lien :
 * - OFF : aucune analyse au clic ;
 * - MONITOR : analyse et journal, jamais d'avertissement ni de blocage ;
 * - PROTECT : avertissement (contournable) ou blocage selon le score ;
 * - STRICT : tout avertissement devient un blocage, et une analyse incomplète bloque.
 */
export const SECURITY_MODES = ["OFF", "MONITOR", "PROTECT", "STRICT"] as const;
export type SecurityMode = (typeof SECURITY_MODES)[number];

export type SecurityPolicy = {
    mode: SecurityMode;
    /** Domaines du client à protéger de l'imitation (en plus de PROTECTED_DOMAINS). */
    protectedDomains: string[];
    /** Domaines de confiance : coupe les heuristiques, jamais les flux de menaces. */
    allowlist: string[];
    /** Domaines toujours bloqués pour ce workspace. */
    blocklist: string[];
};

/** Analyse globale (cache partagé) à laquelle la politique du workspace s'applique. */
export type ScanFacts = {
    url: string;
    finalUrl: string | null;
    chain: { url: string }[];
    signals: Signal[];
    incomplete: string[];
};

export type PolicyOutcome = { verdict: Verdict; score: number; signals: Signal[] };

const SOURCE = "policy";

/** Indices tirés des listes de marques, mots et extensions (règles de détection). */
const BRAND_CODES = new Set(["brand_impersonation", "phishing_words", "risky_tld"]);

/** `host` est `domain` ou l'un de ses sous-domaines. */
export function matchesDomain(host: string, domain: string): boolean {
    const h = host.toLowerCase().replace(/\.$/, "");
    const d = domain.toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
    return h === d || h.endsWith(`.${d}`);
}

function hostsOf(facts: ScanFacts): string[] {
    const urls = [facts.url, ...facts.chain.map((h) => h.url), ...(facts.finalUrl ? [facts.finalUrl] : [])];
    return [...new Set(urls.map((u) => hostOfUrl(u)).filter((h): h is string => Boolean(h)))];
}

/**
 * Applique la politique d'un workspace à une analyse globale. Pur, sans réseau :
 * l'analyse est partagée (cache), seules les listes du workspace changent le verdict.
 */
export function applyPolicy(
    facts: ScanFacts,
    policy: SecurityPolicy,
    thresholds: RiskThresholds,
    rules: DetectionRules,
    options: { recheckBrands?: boolean } = {},
): PolicyOutcome {
    const hosts = hostsOf(facts);
    // Poids en vigueur (communs ou du workspace), même pour une analyse mise en cache avant
    // une modification. Les preuves directes (flux, listes noires) gardent leur poids.
    let signals = facts.signals.map((s) => {
        const weight = s.critical ? undefined : (rules.scores as Record<string, number>)[s.code];
        return weight === undefined ? s : { ...s, score: weight };
    });

    // Marques, mots ou extensions propres au workspace : on refait ces indices avec ses règles.
    if (options.recheckBrands) {
        signals = signals.filter((s) => !(s.source === "heuristics" && BRAND_CODES.has(s.code)));
        for (const host of hosts) {
            signals.push(...analyzeHost(host, [], rules).filter((s) => BRAND_CODES.has(s.code)));
        }
    }

    const blocked = hosts.find((h) => policy.blocklist.some((d) => matchesDomain(h, d)));
    if (blocked) {
        signals.push({ source: SOURCE, code: "workspace_blocklist", score: 100, critical: true, detail: `${blocked} is on this workspace's blocklist` });
    }

    if (policy.protectedDomains.length) {
        for (const host of hosts) signals.push(...analyzeHost(host, policy.protectedDomains, rules, { knownBrands: false }));
    }

    // Liste blanche : la destination finale est de confiance, on ne garde que les preuves directes.
    const finalHost = hostOfUrl(facts.finalUrl ?? facts.url);
    if (finalHost && policy.allowlist.some((d) => matchesDomain(finalHost, d))) {
        signals = signals.filter((s) => s.critical);
    }

    signals = dedupeSignals(signals);
    let { score, verdict } = assessRisk(signals, thresholds);
    // SCAN_FAIL_MODE=warn : le scanner a déjà transformé une analyse incomplète en avertissement.
    if (verdict === "ALLOW" && signals.some((s) => s.code === "scan_incomplete")) verdict = "WARN";

    if (policy.mode === "STRICT") {
        if (verdict === "WARN") verdict = "BLOCK";
        if (verdict === "ALLOW" && facts.incomplete.length) {
            signals.push({ source: SOURCE, code: "strict_incomplete", score: 0, detail: `strict mode: checks not completed (${facts.incomplete.join(", ")})` });
            verdict = "BLOCK";
        }
    }
    return { verdict, score, signals };
}

/** Une politique décide-t-elle seulement de journaliser (OFF, MONITOR) ? */
export const enforces = (mode: SecurityMode) => mode === "PROTECT" || mode === "STRICT";

/** Listes saisies par l'utilisateur : minuscules, sans doublon, sans schéma ni chemin. */
export function normalizeDomains(list: string[]): string[] {
    const out = new Set<string>();
    for (const raw of list) {
        const d = raw
            .trim()
            .toLowerCase()
            .replace(/^[a-z]+:\/\//, "")
            .replace(/[/?#].*$/, "")
            .replace(/^\*\./, "")
            .replace(/\.$/, "");
        if (d) out.add(d);
    }
    return [...out];
}
