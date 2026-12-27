import { shortUrlOf } from "../presenters";
import { readFile } from "node:fs/promises";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import QRCode from "qrcode";
import { z } from "zod";
import type { Container } from "../../../container";
import { reasonsOf } from "../../../application/security/ClickProtection";
import { LinkUnavailableError, NotFoundError, UrlBlockedError } from "../../../domain/errors";
import {
    blockedPage,
    confirmPage,
    notFoundPage,
    passwordPage,
    previewPage,
    reportLink,
    reportPage,
    trainingPage,
    unavailablePage,
    verifyPage,
    warningPage,
} from "../views";
import { AbuseReportBody, QrQuery, ReportQuery, VerifyBody } from "../schemas";

const CodeParams = z.object({ code: z.string().min(1).max(64) });
const TokenParams = z.object({ token: z.string().min(8).max(4_096) });
const ACK_PARAM = "klio_ack";
/** GIF transparent 1×1 (pixel d'ouverture des exercices). */
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const DASHBOARD_PATH = new URL("../../../../public/dashboard.html", import.meta.url);

function stringQuery(query: unknown): Record<string, string> {
    return Object.fromEntries(
        Object.entries((query ?? {}) as Record<string, unknown>).filter(
            (e): e is [string, string] => typeof e[1] === "string",
        ),
    );
}

/** Première langue préférée du visiteur (ex. « fr-FR »), ou null si l'en-tête est absent ou invalide. */
export function languageOf(headers: Record<string, unknown>): string | null {
    const raw = headers["accept-language"];
    if (typeof raw !== "string") return null;
    const tag = raw.split(",")[0]?.split(";")[0]?.trim() ?? "";
    if (!/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(tag)) return null;
    const [lang, region] = tag.split("-");
    return region ? `${lang!.toLowerCase()}-${region.length === 2 ? region.toUpperCase() : region}` : lang!.toLowerCase();
}

/** En-têtes pays des CDN courants (Cloudflare, CloudFront, Vercel, Fastly/autres). */
const EDGE_COUNTRY_HEADERS = ["cf-ipcountry", "cloudfront-viewer-country", "x-vercel-ip-country", "x-country-code"];

function edgeCountryOf(headers: Record<string, unknown>): string | null {
    for (const name of EDGE_COUNTRY_HEADERS) {
        const v = headers[name];
        if (typeof v === "string" && v.trim()) return v.trim().toUpperCase();
    }
    return null;
}

export function publicRoutes(c: Container): FastifyPluginAsyncZod {
    const base = c.env.PUBLIC_BASE_URL.replace(/\/$/, "");
    const html = "text/html; charset=utf-8";
    const userAgentOf = (headers: Record<string, unknown>) =>
        typeof headers["user-agent"] === "string" ? headers["user-agent"] : "unknown";

    return async (app) => {
        // Pages servies aux visiteurs : ni script, ni ressource externe (hors image d'aperçu), ni cadre.
        app.addHook("onSend", async (req, reply, payload) => {
            if (req.routeOptions.url === "/dashboard") return payload;
            if (!String(reply.getHeader("content-type") ?? "").startsWith("text/html")) return payload;
            reply
                .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; frame-ancestors 'none'")
                .header("x-frame-options", "DENY")
                .header("referrer-policy", "strict-origin-when-cross-origin");
            return payload;
        });
        app.get("/health", { schema: { tags: ["system"] }, config: { rateLimit: false } }, async (_req, reply) => {
            const [db, redis] = await Promise.all([
                c.prisma.$queryRaw`SELECT 1`.then(() => true, () => false),
                c.redis.ping().then(() => true, () => false),
            ]);
            return reply.code(db && redis ? 200 : 503).send({ status: db && redis ? "ok" : "degraded", db, redis });
        });

        app.get("/favicon.ico", { schema: { hide: true } }, async (_req, reply) => reply.code(204).send());
        app.get("/robots.txt", { schema: { hide: true } }, async (_req, reply) =>
            reply.type("text/plain").send("User-agent: *\nDisallow: /\n"),
        );

        app.get("/dashboard", { schema: { hide: true } }, async (_req, reply) =>
            reply.type("text/html; charset=utf-8").send(await readFile(DASHBOARD_PATH, "utf8")),
        );

        // --- Vérification publique ---------------------------------------------------

        app.get("/verify/:code", { schema: { tags: ["verification"], params: CodeParams } }, async (req, reply) => {
            try {
                const report = await c.useCases.verificationReport.execute(req.params.code, { limit: 1_000 });
                return reply.type("text/html; charset=utf-8").send(verifyPage(report, new URL(base).host));
            } catch (err) {
                if (err instanceof NotFoundError) return reply.code(404).type("text/html").send(notFoundPage());
                throw err;
            }
        });

        app.get(
            "/verify/:code/report.json",
            {
                schema: {
                    tags: ["verification"],
                    summary: "Merkle proofs of all anchored clicks of a public link",
                    params: CodeParams,
                    querystring: ReportQuery,
                },
            },
            async (req) => c.useCases.verificationReport.execute(req.params.code, req.query),
        );

        app.post(
            "/verify",
            {
                schema: {
                    tags: ["verification"],
                    summary: "Verify a proof (locally and on-chain)",
                    body: VerifyBody,
                },
            },
            async (req) => c.useCases.verifyProof.execute(req.body),
        );

        // --- Lien court ---------------------------------------------------------------

        app.get(
            "/:code/qr",
            { schema: { tags: ["links"], summary: "QR code of the short link", params: CodeParams, querystring: QrQuery } },
            async (req, reply) => {
                const link = await c.repos.links.findByCode(req.params.code);
                const via = await c.domains.match(req.hostname);
                if (!link || (via && link.domainHost !== via.hostname)) throw new NotFoundError("Link");
                const url = shortUrlOf(link, base);
                const options = { errorCorrectionLevel: "H" as const, margin: 2, width: req.query.size };
                reply.header("cache-control", "public, max-age=86400");
                if (req.query.format === "svg") {
                    return reply.type("image/svg+xml").send(await QRCode.toString(url, { ...options, type: "svg" }));
                }
                return reply.type("image/png").send(await QRCode.toBuffer(url, { ...options, type: "png" }));
            },
        );

        const redirect = async (
            req: { params: { code: string }; query: unknown; ip: string; hostname: string; headers: Record<string, unknown> },
            reply: import("fastify").FastifyReply,
            password?: string,
            confirmed = false,
        ) => {
            const code = req.params.code;
            const { [ACK_PARAM]: ack, ...query } = stringQuery(req.query);
            try {
                const outcome = await c.useCases.resolveRedirect.execute({
                    code,
                    ip: req.ip,
                    userAgent: userAgentOf(req.headers),
                    referer: typeof req.headers.referer === "string" ? req.headers.referer : null,
                    query,
                    password,
                    ack,
                    confirmed,
                    language: languageOf(req.headers),
                    edgeCountryCode: c.env.trustProxy ? edgeCountryOf(req.headers) : null,
                    viaDomain: (await c.domains.match(req.hostname))?.hostname ?? null,
                });
                reply.header("cache-control", "private, no-store").header("x-robots-tag", "noindex");
                switch (outcome.kind) {
                    case "redirect":
                        // 303 après un formulaire, pour que le navigateur suive en GET.
                        return reply.redirect(outcome.url, password !== undefined || confirmed ? 303 : 302);
                    case "password":
                        return reply
                            .code(outcome.invalid ? 401 : 200)
                            .type("text/html; charset=utf-8")
                            .send(passwordPage(code, outcome.invalid));
                    case "preview":
                        return reply.type("text/html; charset=utf-8").send(previewPage(outcome.link, shortUrlOf(outcome.link, base), outcome.url));
                    case "confirm": {
                        const params = new URLSearchParams({ ...query, ...(ack ? { [ACK_PARAM]: ack } : {}) }).toString();
                        return reply.type(html).send(confirmPage(`/${encodeURIComponent(code)}${params ? `?${params}` : ""}`, code));
                    }
                    case "warning": {
                        const params = new URLSearchParams({ ...query, [ACK_PARAM]: outcome.ack });
                        return reply
                            .type(html)
                            .send(warningPage(outcome.url, reasonsOf(outcome.scan), `/${encodeURIComponent(code)}?${params}`, reportLink(code)));
                    }
                }
            } catch (err) {
                if (err instanceof NotFoundError) {
                    return reply.code(404).type("text/html; charset=utf-8").send(notFoundPage());
                }
                if (err instanceof UrlBlockedError) {
                    return reply.code(403).type(html).send(blockedPage(err.reasons, reportLink(code)));
                }
                if (err instanceof LinkUnavailableError) {
                    return reply
                        .code(err.reason === "blocked" ? 403 : 410)
                        .type("text/html; charset=utf-8")
                        .send(unavailablePage(err.reason));
                }
                throw err;
            }
        };

        // --- Liens protégés des e-mails ---------------------------------------------------

        app.get(
            "/s/:token",
            { schema: { tags: ["mail"], summary: "Protected link: click-time check, then redirect", params: TokenParams } },
            async (req, reply) => {
                const url = c.safeLinks.unwrap(req.params.token);
                reply.header("cache-control", "private, no-store").header("x-robots-tag", "noindex");
                if (!url) return reply.code(404).type(html).send(notFoundPage());
                const { [ACK_PARAM]: ack } = stringQuery(req.query);
                try {
                    const outcome = await c.safeLinks.open(url, {
                        ipHash: c.ipPrivacy.hash(req.ip),
                        userAgent: userAgentOf(req.headers),
                        ack,
                    });
                    if (outcome.kind === "redirect") return reply.redirect(outcome.url, 302);
                    const continueUrl = `/s/${req.params.token}?${new URLSearchParams({ [ACK_PARAM]: outcome.ack })}`;
                    return reply.type(html).send(warningPage(outcome.url, reasonsOf(outcome.scan), continueUrl));
                } catch (err) {
                    if (err instanceof UrlBlockedError) return reply.code(403).type(html).send(blockedPage(err.reasons));
                    throw err;
                }
            },
        );

        // --- Exercices de phishing -------------------------------------------------------

        app.get("/p/:token", { schema: { hide: true, params: TokenParams } }, async (req, reply) => {
            reply.header("cache-control", "private, no-store").header("x-robots-tag", "noindex");
            const tracked = await c.useCases.campaignTracker.click(req.params.token, userAgentOf(req.headers));
            if (!tracked) return reply.code(404).type(html).send(notFoundPage());
            if (tracked.trainingUrl) return reply.redirect(tracked.trainingUrl, 302);
            return reply.type(html).send(trainingPage(tracked.campaignName));
        });

        app.get("/p/:token/o.gif", { schema: { hide: true, params: TokenParams } }, async (req, reply) => {
            await c.useCases.campaignTracker.open(req.params.token, userAgentOf(req.headers));
            return reply.header("cache-control", "private, no-store").type("image/gif").send(PIXEL);
        });

        app.post(
            "/p/:token/report",
            {
                schema: { tags: ["campaigns"], summary: "Report an exercise e-mail (report button)", params: TokenParams },
                config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
            },
            async (req) => ({ reported: await c.useCases.campaignTracker.report(req.params.token) }),
        );

        // --- Signalement d'abus ------------------------------------------------------------

        app.get("/:code/report", { schema: { hide: true, params: CodeParams } }, async (req, reply) => {
            if (!(await c.repos.links.findByCode(req.params.code))) return reply.code(404).type(html).send(notFoundPage());
            return reply.type(html).send(reportPage(req.params.code, AbuseReportBody.shape.reason.options, false));
        });

        app.post(
            "/:code/report",
            {
                schema: {
                    tags: ["security"],
                    summary: "Report a short link used for phishing or malware",
                    params: CodeParams,
                    body: AbuseReportBody,
                },
                config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
            },
            async (req, reply) => {
                const result = await c.useCases.reportAbuse.execute({
                    code: req.params.code,
                    ...req.body,
                    ipHash: c.ipPrivacy.hash(req.ip),
                });
                // Formulaire de la page de signalement : on répond par une page.
                if (req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) {
                    return reply.type(html).send(reportPage(req.params.code, [], true));
                }
                return reply.code(result.created ? 202 : 200).send({ received: true, id: result.report.id });
            },
        );

        app.get("/:code", { schema: { tags: ["links"], summary: "Redirect (public entry point)", params: CodeParams } }, (req, reply) =>
            redirect(req, reply),
        );

        app.post(
            "/:code",
            {
                schema: {
                    hide: true,
                    params: CodeParams,
                    body: z.object({ password: z.string().max(128).optional(), confirm: z.literal("1").optional() }),
                },
                config: { rateLimit: { max: 10, timeWindow: "1 minute", skipOnError: false } },
            },
            (req, reply) => redirect(req, reply, req.body.password, req.body.confirm === "1"),
        );
    };
}
