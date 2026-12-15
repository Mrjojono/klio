import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Container } from "../../../container";
import { BusinessRuleError, NotFoundError } from "../../../domain/errors";
import { reasonsOf } from "../../../application/security/ClickProtection";
import type { Verdict } from "../../../domain/security/risk";
import { presentLink, presentScan } from "../presenters";
import { AbuseReportPageResponse, CheckBatchResponse, ErrorResponse, FeedsResponse, QueuedResponse, RegistryResponse, ResolveAbuseResponse, ScanLinkResponse, ScanResponse, SecurityEventPageResponse, SecuritySummaryResponse } from "../responses";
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
                    summary: "Scan a URL: final destination, score, signals, screenshot",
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
                    summary: "Fast batch scan (mail gateways: rspamd module, filters)",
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
                    summary: "Convert URLs into protected /s/… links (integrations, mail modules)",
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
                    summary: "Rewrite the links of a raw e-mail (Content-Type: message/rfc822)",
                    description: "Returns the modified message. Header x-klio-rewritten: number of rewritten links.",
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
                    summary: "E-mail checker: scans the links of a forwarded message and replies to the sender",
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
                    summary: "Click-time security decisions",
                    querystring: SecurityEventsQuery,
                    response: { 200: SecurityEventPageResponse },
                },
            },
            async (req) =>
                c.repos.securityEvents.list({
                    ...req.query,
                    workspaceId: req.principal.workspaceId,
                    includePlatform: req.principal.superAdmin,
                }),
        );

        app.get(
            "/security/summary",
            { schema: { tags: ["security"], querystring: SummaryQuery, response: { 200: SecuritySummaryResponse } } },
            async (req) =>
                c.repos.securityEvents.summary(new Date(Date.now() - req.query.days * 86_400_000), {
                    workspaceId: req.principal.workspaceId,
                    includePlatform: req.principal.superAdmin,
                }),
        );

        app.get("/security/feeds", { schema: { tags: ["security"], summary: "Threat feed status", response: { 200: FeedsResponse } } }, async () => {
            const feeds = await Promise.all(
                c.feeds.map(async (f) => {
                    const meta = await c.redis.get(`klio:feed:${f.name.slice("feed:".length)}:meta`);
                    const parsed = meta ? (JSON.parse(meta) as { entries?: number; syncedAt?: string }) : {};
                    return { name: f.name, entries: parsed.entries ?? 0, syncedAt: parsed.syncedAt ?? null };
                }),
            );
            return { feeds };
        });

        app.post("/security/feeds/sync", { schema: { tags: ["security"], summary: "Sync threat feeds now", response: { 202: QueuedResponse } }, config: { platform: true } }, async (_req, reply) => {
            await c.jobs.enqueue("feeds.sync", { trigger: "manual" });
            return reply.code(202).send({ queued: true as const });
        });

        app.get(
            "/security/registry",
            { schema: { tags: ["security"], summary: "Anchoring contract roles and monitoring status", response: { 200: RegistryResponse } } },
            async (_req, reply) => {
                const monitor = c.registryMonitor;
                if (!monitor) return { configured: false as const };
                const roles = await monitor.roles();
                const cursor = await c.state.get(
                    `klio:registry:${monitor.chainId}:${monitor.contractAddress.toLowerCase()}:cursor`,
                );
                return {
                    configured: true as const,
                    chainId: monitor.chainId,
                    contractAddress: monitor.contractAddress,
                    ...roles,
                    // Un owner égal à la clé d'ancrage annule la séparation des rôles.
                    ownerIsHotKey: roles.owner.toLowerCase() === roles.anchorer.toLowerCase(),
                    watchedUpToBlock: cursor,
                };
            },
        );

        app.post("/security/registry/watch", { schema: { tags: ["security"], summary: "Check the contract events now", response: { 202: QueuedResponse, 404: ErrorResponse } }, config: { platform: true } }, async (_req, reply) => {
            if (!c.useCases.watchRegistry) {
                return reply.code(404).send({ error: { code: "REGISTRY_NOT_CONFIGURED", message: "No on-chain registry" } });
            }
            await c.jobs.enqueue("registry.watch", { trigger: "manual" });
            return reply.code(202).send({ queued: true as const });
        });

        app.post(
            "/links/:ref/scan",
            { schema: { tags: ["security"], summary: "Rescan the destinations of a link", params: LinkParams, response: { 200: ScanLinkResponse } } },
            async (req) => {
                const result = await c.useCases.scanLink.execute(req.params.ref, "manual", req.principal);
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
            { schema: { tags: ["security"], summary: "Abuse reports sent by visitors", querystring: AbuseReportsQuery, response: { 200: AbuseReportPageResponse } } },
            async (req) => {
                const page = await c.repos.abuseReports.list({ ...req.query, workspaceId: req.principal.workspaceId });
                // Le code court rend le signalement lisible dans la console (une page = au plus 100 liens).
                const codes = new Map<string, string | null>();
                for (const id of new Set(page.items.map((r) => r.linkId))) codes.set(id, (await c.repos.links.findById(id))?.code ?? null);
                return { ...page, items: page.items.map((r) => ({ ...r, linkCode: codes.get(r.linkId) ?? null })) };
            },
        );

        app.post(
            "/abuse-reports/:id/resolve",
            {
                schema: {
                    tags: ["security"],
                    summary: "Dismiss a report or block the link",
                    params: IdParams,
                    body: ResolveAbuseBody,
                    response: { 200: ResolveAbuseResponse },
                },
            },
            async (req) => c.useCases.resolveAbuse.execute(req.params.id, req.body.action, req.body.note, req.principal),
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
