import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { resolveLink } from "../../../application/links/resolveLink";
import type { Container } from "../../../container";
import { BusinessRuleError } from "../../../domain/errors";
import { presentDelivery, presentLink } from "../presenters";
import { DeliveriesQuery, LinkParams, WebhookBody } from "../schemas";

export function webhookRoutes(c: Container): FastifyPluginAsyncZod {
    const tags = ["webhooks"];
    const base = c.env.PUBLIC_BASE_URL;

    return async (app) => {
        app.put(
            "/links/:ref/webhook",
            {
                schema: {
                    tags,
                    summary: "Configurer le webhook (secret généré si absent, renvoyé une seule fois)",
                    params: LinkParams,
                    body: WebhookBody,
                },
            },
            async (req) => {
                const { link, generatedSecret } = await c.useCases.configureWebhook.set(
                    req.params.ref,
                    req.body.url,
                    req.body.secret,
                );
                return presentLink(link, base, { webhookSecret: generatedSecret });
            },
        );

        app.delete("/links/:ref/webhook", { schema: { tags, params: LinkParams } }, async (req, reply) => {
            await c.useCases.configureWebhook.remove(req.params.ref);
            return reply.code(204).send();
        });

        app.post(
            "/links/:ref/webhook/test",
            { schema: { tags, summary: "Envoyer un événement webhook.test", params: LinkParams } },
            async (req, reply) => {
                const link = await resolveLink(c.repos.links, req.params.ref);
                const delivery = await c.emitter.emit(link, "webhook.test", { message: "Hello from Klio" });
                if (!delivery) throw new BusinessRuleError("WEBHOOK_NOT_CONFIGURED", "This link has no webhook");
                return reply.code(202).send(presentDelivery(delivery));
            },
        );

        app.get(
            "/links/:ref/webhook/deliveries",
            { schema: { tags, params: LinkParams, querystring: DeliveriesQuery } },
            async (req) => {
                const link = await resolveLink(c.repos.links, req.params.ref);
                const page = await c.repos.webhooks.list(link.id, req.query);
                return { items: page.items.map(presentDelivery), nextCursor: page.nextCursor };
            },
        );

        app.post(
            "/links/:ref/webhook/deliveries/:id/redeliver",
            { schema: { tags, params: LinkParams.extend({ id: z.uuid() }) } },
            async (req, reply) => {
                await c.useCases.redeliverWebhook.execute(req.params.ref, req.params.id);
                return reply.code(202).send({ queued: true });
            },
        );
    };
}
