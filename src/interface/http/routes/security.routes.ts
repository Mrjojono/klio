import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Container } from "../../../container";
import { BusinessRuleError, NotFoundError } from "../../../domain/errors";
import { reasonsOf } from "../../../application/security/ClickProtection";
import type { Verdict } from "../../../domain/security/risk";
import { presentLink, presentScan } from "../presenters";
import {
    CheckBatchResponse,
    ScanResponse,
    SecurityEventPageResponse,
    SecuritySummaryResponse,
} from "../responses";
import {
    AbuseReportsQuery,
    CheckBatchBody,
    CheckBody,
    IdParams,
    LinkParams,
    ResolveAbuseBody,
    SafeLinksBody,
    SecurityEventsQuery,
    SummaryQuery,
} from "../schemas";

const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
const MAX_CHECK_MESSAGE_BYTES = 5 * 1024 * 1024;
const RAW_TYPES = ["message/rfc822", "application/octet-stream"];

function rawBody(body: unknown): Buffer {
    if (!Buffer.isBuffer(body) || body.length === 0) {
        throw new BusinessRuleError("EMPTY_MESSAGE", "Send the raw message with Content-Type: message/rfc822");
    }
    return body;
}

export function securityRoutes(c: Container): FastifyPluginAsyncZod {
    const base = c.env.PUBLIC_BASE_URL.replace(/\/$/, "");

    return async (app) => {
        // Messages bruts (Postfix, scripts) : octets préservés.
        app.addContentTypeParser(RAW_TYPES, { parseAs: "buffer", bodyLimit: MAX_MESSAGE_BYTES }, (_req, body, done) =>
            done(null, body),
        );

        // --- Vérificateur de liens ---------------------------------------------------

        app.post(
            "/check",
            {
                schema: {
                    tags: ["security"],
                    summary: "Analyser une URL : destination finale, score, signaux, capture d'écran",
                    body: CheckBody,
                    response: { 200: ScanResponse },
                },
            },
            async (req) =>
                presentScan(
                    await c.scanner.scan(req.body.url, {
                        trigger: "check",
                        timeoutMs: 20_000,
                        useCache: false,
                        resolveRedirects: "always",
                        screenshot: req.body.screenshot,
                    }),
                ),
        );

        app.post(
            "/check/batch",
            {
                schema: {
                    tags: ["security"],
                    summary: "Analyse groupée rapide (passerelles mail : module rspamd, filtres)",
                    body: CheckBatchBody,
                    response: { 200: CheckBatchResponse },
                },
            },
            async (req) => {
                const { timeoutMs, resolveRedirects } = req.body;
                const urls = [...new Set(req.body.urls.filter((u) => /^https?:\/\//i.test(u)))];
                const rank: Record<Verdict, number> = { ALLOW: 0, WARN: 1, BLOCK: 2 };
                const results = await mapLimit(urls, 8, async (url) => {
                    try {
                        const scan = await c.scanner.scan(url, { trigger: "mail", timeoutMs, useCache: true, resolveRedirects });
                        return {
                            url,
                            verdict: scan.verdict,
                            score: scan.score,
                            reasons: reasonsOf(scan),
                            finalUrl: scan.finalUrl,
                            incomplete: scan.incomplete,
                            scanId: scan.id,
                        };
                    } catch {
                        return { url, verdict: null, score: null, reasons: [], finalUrl: null, incomplete: ["error"], scanId: null };
                    }
                });
                const scored = results.filter((r) => r.verdict != null);
                return {
                    verdict: scored.reduce<Verdict>((v, r) => (rank[r.verdict!] > rank[v] ? r.verdict! : v), "ALLOW"),
                    score: Math.max(0, ...scored.map((r) => r.score!)),
                    errors: results.length - scored.length,
                    results,
                };
            },
        );

        app.get("/scans/:id", { schema: { tags: ["security"], params: IdParams, response: { 200: ScanResponse } } }, async (req) => {
            const scan = await c.repos.scans.findById(req.params.id);
            if (!scan) throw new NotFoundError("Scan");
            return presentScan(scan);
        });

        app.get("/scans/:id/screenshot", { schema: { tags: ["security"], params: IdParams } }, async (req, reply) => {
            const png = await c.repos.scans.findScreenshot(req.params.id);
            if (!png) throw new NotFoundError("Screenshot");
            // Capture d'une page potentiellement hostile : jamais interprétée autrement qu'en image.
            return reply
                .type("image/png")
                .header("content-security-policy", "default-src 'none'")
                .header("x-content-type-options", "nosniff")
                .send(Buffer.from(png));
        });

        // --- E-mail -------------------------------------------------------------------

        app.post(
            "/safe-links",
            {
                schema: {
                    tags: ["mail"],
                    summary: "Convertir des URL en liens protégés /s/… (intégrations, modules mail)",
                    body: SafeLinksBody,
                },
            },
            async (req) => ({
                links: req.body.urls.map((url) => ({
                    url,
                    safeUrl: c.safeLinks.shouldWrap(url) ? c.safeLinks.wrap(url) : url,
                })),
            }),
        );

        app.post(
            "/mail/rewrite",
            {
                schema: {
                    tags: ["mail"],
                    summary: "Réécrire les liens d'un e-mail brut (Content-Type: message/rfc822)",
                    description: "Renvoie le message modifié. En-tête x-klio-rewritten : nombre de liens réécrits.",
                },
            },
            async (req, reply) => {
                const { message, rewritten } = c.useCases.rewriteEmail.execute(rawBody(req.body));
                return reply
                    .type("message/rfc822")
                    .header("x-klio-rewritten", String(rewritten))
                    .send(Buffer.from(message));
            },
        );

        app.post(
            "/mail/check",
            {
                schema: {
                    tags: ["mail"],
                    summary: "Vérificateur par e-mail : analyse les liens d'un message transféré et répond à l'expéditeur",
                },
                bodyLimit: MAX_CHECK_MESSAGE_BYTES,
            },
            async (req, reply) => {
                const raw = rawBody(req.body);
                await c.jobs.enqueue("mail.check", { raw: raw.toString("latin1") });
                return reply.code(202).send({ queued: true, bytes: raw.length });
            },
        );

        // --- Journal et administration -------------------------------------------------

        app.get(
            "/security/events",
            {
                schema: {
                    tags: ["security"],
                    summary: "Décisions prises au clic",
                    querystring: SecurityEventsQuery,
                    response: { 200: SecurityEventPageResponse },
                },
            },
            async (req) => c.repos.securityEvents.list(req.query),
        );

        app.get(
            "/security/summary",
            { schema: { tags: ["security"], querystring: SummaryQuery, response: { 200: SecuritySummaryResponse } } },
            async (req) => c.repos.securityEvents.summary(new Date(Date.now() - req.query.days * 86_400_000)),
        );

        app.get("/security/feeds", { schema: { tags: ["security"], summary: "État des flux de menaces" } }, async () => {
            const feeds = await Promise.all(
                c.feeds.map(async (f) => {
                    const meta = await c.redis.get(`klio:feed:${f.name.slice("feed:".length)}:meta`);
                    return { name: f.name, ...(meta ? (JSON.parse(meta) as object) : { entries: 0, syncedAt: null }) };
                }),
            );
            return { feeds };
        });

        app.post("/security/feeds/sync", { schema: { tags: ["security"] } }, async (_req, reply) => {
            await c.jobs.enqueue("feeds.sync", { trigger: "manual" });
            return reply.code(202).send({ queued: true });
        });

        app.get(
            "/security/registry",
            { schema: { tags: ["security"], summary: "Rôles du contrat d'ancrage et état de la surveillance" } },
            async (_req, reply) => {
                const monitor = c.registryMonitor;
                if (!monitor) return reply.code(404).send({ error: { code: "REGISTRY_NOT_CONFIGURED", message: "No on-chain registry" } });
                const roles = await monitor.roles();
                const cursor = await c.state.get(
                    `klio:registry:${monitor.chainId}:${monitor.contractAddress.toLowerCase()}:cursor`,
                );
                return {
                    chainId: monitor.chainId,
                    contractAddress: monitor.contractAddress,
                    ...roles,
                    // Un owner égal à la clé d'ancrage annule la séparation des rôles.
                    ownerIsHotKey: roles.owner.toLowerCase() === roles.anchorer.toLowerCase(),
                    watchedUpToBlock: cursor,
                };
            },
        );

        app.post("/security/registry/watch", { schema: { tags: ["security"] } }, async (_req, reply) => {
            if (!c.useCases.watchRegistry) {
                return reply.code(404).send({ error: { code: "REGISTRY_NOT_CONFIGURED", message: "No on-chain registry" } });
            }
            await c.jobs.enqueue("registry.watch", { trigger: "manual" });
            return reply.code(202).send({ queued: true });
        });

        app.post(
            "/links/:ref/scan",
            { schema: { tags: ["security"], summary: "Réanalyser les destinations d'un lien", params: LinkParams } },
            async (req) => {
                const result = await c.useCases.scanLink.execute(req.params.ref, "manual");
                return {
                    link: presentLink(result.link, base),
                    blocked: result.blocked,
                    riskScore: result.riskScore,
                    scans: result.scans.map(presentScan),
                };
            },
        );

        app.get(
            "/abuse-reports",
            { schema: { tags: ["security"], querystring: AbuseReportsQuery } },
            async (req) => c.repos.abuseReports.list(req.query),
        );

        app.post(
            "/abuse-reports/:id/resolve",
            {
                schema: {
                    tags: ["security"],
                    summary: "Classer un signalement (dismiss) ou bloquer le lien (block)",
                    params: IdParams,
                    body: ResolveAbuseBody,
                },
            },
            async (req) => c.useCases.resolveAbuse.execute(req.params.id, req.body.action, req.body.note),
        );
    };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out = new Array<R>(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i]!);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}
