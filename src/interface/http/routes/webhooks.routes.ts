import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { resolveLink } from "../../../application/links/resolveLink";
import type { Container } from "../../../container";
import { BusinessRuleError } from "../../../domain/errors";
import { presentDelivery, presentLink } from "../presenters";
import {
    DeliveryPageResponse,
    DeliveryResponse,
    WebhookAlertSettingsResponse,
    CreatedWebhookEndpointResponse,
    WebhookEndpointListResponse,
    WebhookEndpointResponse,
    WebhookOutageListResponse,
    LinkResponse,
    QueuedResponse,
    WebhookReliabilityResponse,
    WorkspaceDeliveryPageResponse,
} from "../responses";
import { DeliveriesQuery, IdParams, LinkParams, WebhookAlertSettingsBody, WebhookBody, WebhookEndpointBody, WebhookEndpointPatch } from "../schemas";

export function webhookRoutes(c: Container): FastifyPluginAsyncZod {
    const tags = ["webhooks"];
    const base = c.env.PUBLIC_BASE_URL;

    return async (app) => {
        app.put(
            "/links/:ref/webhook",
            {
                schema: {
                    tags,
                    summary: "Configure the webhook (secret generated when omitted, returned once)",
                    params: LinkParams,
                    body: WebhookBody,
                    response: { 200: LinkResponse },
                },
            },
            async (req) => {
                const { link, generatedSecret } = await c.useCases.configureWebhook.set(
                    req.params.ref,
                    req.body.url,
                    req.body.secret,
                    req.principal,
                );
                return presentLink(link, base, { webhookSecret: generatedSecret });
            },
        );

        app.delete("/links/:ref/webhook", { schema: { tags, params: LinkParams } }, async (req, reply) => {
            await c.useCases.configureWebhook.remove(req.params.ref, req.principal);
            return reply.code(204).send();
        });

        app.post(
            "/links/:ref/webhook/test",
            { schema: { tags, summary: "Send a webhook.test event", params: LinkParams, response: { 202: DeliveryResponse } } },
            async (req, reply) => {
                const link = await resolveLink(c.repos.links, req.params.ref, req.principal);
                const delivery = await c.emitter.testLink(link);
                if (!delivery) throw new BusinessRuleError("WEBHOOK_NOT_CONFIGURED", "This link has no webhook");
                return reply.code(202).send(presentDelivery(delivery));
            },
        );

        app.get(
            "/links/:ref/webhook/deliveries",
            { schema: { tags, summary: "Webhook deliveries of a link", params: LinkParams, querystring: DeliveriesQuery, response: { 200: DeliveryPageResponse } } },
            async (req) => {
                const link = await resolveLink(c.repos.links, req.params.ref, req.principal);
                const page = await c.repos.webhooks.list(link.id, req.query);
                return { items: page.items.map(presentDelivery), nextCursor: page.nextCursor };
            },
        );

        app.post(
            "/links/:ref/webhook/deliveries/:id/redeliver",
            { schema: { tags, summary: "Send a delivery again", params: LinkParams.extend({ id: z.uuid() }), response: { 202: QueuedResponse } } },
            async (req, reply) => {
                await c.useCases.redeliverWebhook.execute(req.params.ref, req.params.id, req.principal);
                return reply.code(202).send({ queued: true as const });
            },
        );

        // --- File des échecs et fiabilité (tous les liens du workspace) -------------------

        app.get(
            "/webhooks/deliveries",
            {
                schema: {
                    tags,
                    summary: "Webhook deliveries of every link in the workspace (status=FAILED: dead-letter queue)",
                    querystring: DeliveriesQuery,
                    response: { 200: WorkspaceDeliveryPageResponse },
                },
            },
            async (req) => {
                const page = await c.repos.webhooks.listByWorkspace(req.principal.workspaceId, req.query);
                return {
                    items: page.items.map((d) => ({ ...presentDelivery(d), linkCode: d.linkCode, endpointHost: d.endpointHost })),
                    nextCursor: page.nextCursor,
                };
            },
        );

        app.get(
            "/webhooks/reliability",
            {
                schema: {
                    tags,
                    summary: "Delivery success rate, attempts and failing links",
                    querystring: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
                    response: { 200: WebhookReliabilityResponse },
                },
            },
            async (req) => c.repos.webhooks.reliability(req.principal.workspaceId, new Date(Date.now() - req.query.days * 86_400_000)),
        );

        // --- Adresses du workspace : événements de tous les liens (ADR-020) ----------------

        const admin = { role: "ADMIN" } as const;

        app.get(
            "/workspace/webhooks",
            { schema: { tags, summary: "Webhooks of the workspace", response: { 200: WebhookEndpointListResponse } }, config: admin },
            async (req) => ({ items: await c.workspaceWebhooks.list(req.principal) }),
        );

        app.post(
            "/workspace/webhooks",
            {
                schema: { tags, summary: "Add a workspace webhook (the signing secret is returned once)", body: WebhookEndpointBody, response: { 201: CreatedWebhookEndpointResponse } },
                config: admin,
            },
            async (req, reply) => reply.code(201).send(await c.workspaceWebhooks.create(req.principal, req.body)),
        );

        app.patch(
            "/workspace/webhooks/:id",
            { schema: { tags, params: IdParams, body: WebhookEndpointPatch, response: { 200: WebhookEndpointResponse } }, config: admin },
            async (req) => c.workspaceWebhooks.update(req.principal, req.params.id, req.body),
        );

        app.delete("/workspace/webhooks/:id", { schema: { tags, params: IdParams }, config: admin }, async (req, reply) => {
            await c.workspaceWebhooks.remove(req.principal, req.params.id);
            return reply.code(204).send();
        });

        app.post(
            "/workspace/webhooks/:id/test",
            { schema: { tags, summary: "Send a webhook.test event", params: IdParams, response: { 202: DeliveryResponse } }, config: admin },
            async (req, reply) => reply.code(202).send(presentDelivery(await c.workspaceWebhooks.test(req.principal, req.params.id))),
        );

        app.get(
            "/webhooks/outages",
            { schema: { tags, summary: "Webhooks failing repeatedly right now", response: { 200: WebhookOutageListResponse } } },
            async (req) => ({ items: await c.webhookHealth.list(req.principal) }),
        );

        app.get(
            "/workspace/webhook-alerts",
            { schema: { tags, summary: "When this workspace is alerted about failing webhooks", response: { 200: WebhookAlertSettingsResponse } } },
            async (req) => c.webhookHealth.settings(req.principal),
        );

        app.put(
            "/workspace/webhook-alerts",
            {
                schema: { tags, summary: "Set the webhook alerts of this workspace", body: WebhookAlertSettingsBody, response: { 200: WebhookAlertSettingsResponse } },
                config: { role: "ADMIN" },
            },
            async (req) => c.webhookHealth.updateSettings(req.principal, req.body),
        );

        app.post(
            "/webhooks/deliveries/retry-failed",
            {
                schema: {
                    tags,
                    summary: "Send failed deliveries again (all, or the given ids; 100 at most)",
                    body: z.object({ ids: z.array(z.uuid()).min(1).max(100).optional() }),
                    response: { 202: z.object({ queued: z.number() }) },
                },
            },
            async (req, reply) => {
                const queued = await c.useCases.redeliverWebhook.retryFailed(req.principal, req.body.ids ?? null);
                return reply.code(202).send({ queued });
            },
        );
    };
}
