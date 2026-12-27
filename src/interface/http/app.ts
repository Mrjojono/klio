import formbody from "@fastify/formbody";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyBaseLogger } from "fastify";
import {
    jsonSchemaTransform,
    serializerCompiler,
    validatorCompiler,
    type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { z } from "zod";
import type { Container } from "../../container";
import { API_VERSION, applyClientIpHeader, idempotency, rewriteVersionedUrl, workspaceQuota } from "./apiGuards";
import { safeEqual } from "../../application/accounts/tokens";
import { authGuard, redactUrl } from "./auth";
import { authRoutes } from "./routes/auth.routes";
import { registerErrorHandling } from "./errors";
import { anchorRoutes } from "./routes/anchors.routes";
import { campaignRoutes } from "./routes/campaigns.routes";
import { linkRoutes } from "./routes/links.routes";
import { clickSpikeRoutes } from "./routes/clickSpikes.routes";
import { qrPlaceRoutes } from "./routes/qrPlaces.routes";
import { linkGroupRoutes } from "./routes/linkGroups.routes";
import { reportRoutes } from "./routes/reports.routes";
import { publicRoutes } from "./routes/public.routes";
import { securityRoutes } from "./routes/security.routes";
import { trackingRoutes } from "./routes/tracking.routes";
import { webhookRoutes } from "./routes/webhooks.routes";
import { workspaceRoutes } from "./routes/workspaces.routes";
import { domainRoutes } from "./routes/domains.routes";
import { registerTracing } from "./tracing";

/** Chemins servis sur un domaine personnalisé : lien, QR, mot de passe, robots. */
const CUSTOM_DOMAIN_PATHS = /^\/(?:[A-Za-z0-9_-]{3,64}(?:\/qr)?|robots\.txt|favicon\.ico|\.well-known\/klio\/domain-check)$/;

export async function buildApp(c: Container, options: { rateLimit?: boolean } = {}) {
    const app = Fastify({
        loggerInstance: c.logger.child(
            { component: "http" },
            {
                serializers: {
                    req: (req: { method: string; url: string; ip?: string }) => ({
                        method: req.method,
                        url: redactUrl(req.url),
                        ip: req.ip,
                    }),
                },
            },
        ) as FastifyBaseLogger,
        trustProxy: c.env.trustProxy,
        bodyLimit: 1_048_576,
        // `/api/v1/...` : adresse versionnée stable, alias de `/api/...`.
        // Premier point du traitement, avant les journaux et les hooks : on y fixe aussi l'IP du client.
        rewriteUrl: (req) => {
            applyClientIpHeader(req.headers, c.env.CLIENT_IP_HEADER);
            return rewriteVersionedUrl(req.url ?? "/");
        },
    }).withTypeProvider<ZodTypeProvider>();

    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerErrorHandling(app);

    registerTracing(app);

    await app.register(formbody);

    app.addHook("onSend", async (_req, reply, payload) => {
        reply.header("x-content-type-options", "nosniff");
        return payload;
    });

    // Métriques HTTP : route (modèle, pas l'URL), méthode, statut.
    app.addHook("onResponse", async (req, reply) => {
        const route = req.routeOptions.url ?? "unmatched";
        if (route === "/metrics") return;
        const status = String(reply.statusCode);
        c.metrics.httpRequests.inc({ route, method: req.method, status });
        c.metrics.httpDuration.observe({ route }, reply.elapsedTime / 1000);
        if (route === "/:code") c.metrics.redirects.inc({ status });
    });
    // Domaines personnalisés (ADR-008) : seuls les liens courts y répondent.
    app.addHook("onRequest", async (req, reply) => {
        const via = await c.domains.match(req.hostname);
        if (!via) return;
        const path = req.url.split("?")[0]!;
        if (path === "/" && (req.method === "GET" || req.method === "HEAD")) {
            if (via.rootRedirectUrl) return reply.redirect(via.rootRedirectUrl, 302);
            return reply.code(404).send({ error: "NOT_FOUND", message: "Nothing here" });
        }
        if (!CUSTOM_DOMAIN_PATHS.test(path)) return reply.code(404).send({ error: "NOT_FOUND", message: "Not found" });
    });

    // Proxy à TLS à la demande (Caddy `on_demand_tls ask`) : certificat seulement pour un domaine vérifié.
    app.get(
        "/.well-known/klio/domain-check",
        { schema: { hide: true, querystring: z.object({ domain: z.string().max(253) }) } },
        async (req, reply) => {
            const ok = (await c.domains.match(req.query.domain)) !== null;
            return reply.code(ok ? 200 : 404).send({ verified: ok });
        },
    );

    if (c.env.METRICS_TOKEN) {
        const token = c.env.METRICS_TOKEN;
        app.get("/metrics", { schema: { hide: true } }, async (req, reply) => {
            const given = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
            if (!safeEqual(given, token)) return reply.code(401).send({ error: "UNAUTHORIZED", message: "Metrics token required" });
            return reply.type("text/plain; version=0.0.4").send(c.metrics.render());
        });
    }
    if (options.rateLimit !== false) {
        await app.register(rateLimit, {
            max: c.env.RATE_LIMIT_MAX,
            timeWindow: "1 minute",
            redis: c.redis,
            nameSpace: "klio:ratelimit:",
            // Redis plein ou absent : les liens doivent continuer de rediriger. Les routes
            // sensibles (connexion, mots de passe) gardent un refus, voir `skipOnError: false`.
            skipOnError: true,
        });
    }

    await app.register(swagger, {
        openapi: {
            info: {
                title: "Klio API",
                version: "2.0.0",
                description:
                    "Stable base path: /api/v1 (/api is an alias of the current version). Writes accept an Idempotency-Key header (replayed for 24 h). Each workspace has a per-minute request quota (x-ratelimit-* headers). Short links with click tracing, webhooks, conversions, verifiable statistics (on-chain Merkle anchoring) and anti-phishing protection (click-time scanning, protected links in e-mails, link checker, awareness campaigns).",
            },
            servers: [{ url: c.env.PUBLIC_BASE_URL }],
            components: {
                securitySchemes: { apiKey: { type: "http", scheme: "bearer" } },
            },
            security: [{ apiKey: [] }],
        },
        transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: "/docs" });

    if (await c.auth.isOpen()) {
        c.logger.warn("Open mode: no ADMIN_API_KEY and no account, the /api management API needs no authentication");
    }

    await app.register(authRoutes(c, { throttle: options.rateLimit !== false }), { prefix: "/api" });
    await app.register(
        async (api) => {
            api.addHook("onRequest", authGuard(c.auth));
            api.addHook("onRequest", async (_req, reply) => {
                reply.header("klio-api-version", API_VERSION);
            });
            if (options.rateLimit !== false) api.addHook("onRequest", workspaceQuota(c.redis, c.env.WORKSPACE_RATE_LIMIT));
            const idem = idempotency(c.redis);
            api.addHook("preHandler", idem.preHandler);
            api.addHook("onSend", idem.onSend);
            await api.register(workspaceRoutes(c));
            await api.register(domainRoutes(c));
            await api.register(linkRoutes(c));
            await api.register(linkGroupRoutes(c));
            await api.register(qrPlaceRoutes(c));
            await api.register(clickSpikeRoutes(c));
            await api.register(reportRoutes(c));
            await api.register(trackingRoutes(c));
            await api.register(webhookRoutes(c));
            await api.register(anchorRoutes(c));
            await api.register(securityRoutes(c));
            await api.register(campaignRoutes(c));
        },
        { prefix: "/api" },
    );

    await app.register(publicRoutes(c));

    return app;
}
