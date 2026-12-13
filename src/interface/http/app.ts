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
import type { Container } from "../../container";
import { adminGuard, Sessions, redactUrl } from "./auth";
import { authRoutes } from "./routes/auth.routes";
import { registerErrorHandling } from "./errors";
import { anchorRoutes } from "./routes/anchors.routes";
import { campaignRoutes } from "./routes/campaigns.routes";
import { linkRoutes } from "./routes/links.routes";
import { publicRoutes } from "./routes/public.routes";
import { securityRoutes } from "./routes/security.routes";
import { trackingRoutes } from "./routes/tracking.routes";
import { webhookRoutes } from "./routes/webhooks.routes";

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
    }).withTypeProvider<ZodTypeProvider>();

    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerErrorHandling(app);

    await app.register(formbody);
    if (options.rateLimit !== false) {
        await app.register(rateLimit, {
            max: c.env.RATE_LIMIT_MAX,
            timeWindow: "1 minute",
            redis: c.redis,
            nameSpace: "klio:ratelimit:",
        });
    }

    await app.register(swagger, {
        openapi: {
            info: {
                title: "Klio API",
                version: "2.0.0",
                description:
                    "Liens courts avec traçage des clics, webhooks, conversions, statistiques vérifiables (ancrage Merkle on-chain) et protection anti-phishing (analyse au clic, liens protégés dans les e-mails, vérificateur, campagnes de sensibilisation).",
            },
            servers: [{ url: c.env.PUBLIC_BASE_URL }],
            components: {
                securitySchemes: { apiKey: { type: "http", scheme: "bearer" } },
            },
            security: c.env.ADMIN_API_KEY ? [{ apiKey: [] }] : [],
        },
        transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: "/docs" });

    if (!c.env.ADMIN_API_KEY) {
        c.logger.warn("ADMIN_API_KEY non défini : l'API de gestion /api est accessible sans authentification");
    }

    const sessions = c.env.ADMIN_API_KEY ? new Sessions(c.env.ADMIN_API_KEY) : null;
    await app.register(authRoutes(c, sessions), { prefix: "/api" });
    await app.register(
        async (api) => {
            api.addHook("onRequest", adminGuard(c.env.ADMIN_API_KEY, sessions));
            await api.register(linkRoutes(c));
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
