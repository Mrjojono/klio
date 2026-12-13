import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { resolveLink } from "../../../application/links/resolveLink";
import type { Container } from "../../../container";
import { DomainError } from "../../../domain/errors";
import { presentLink } from "../presenters";
import { BulkCreateResponse, LinkPageResponse, LinkResponse } from "../responses";
import { BulkCreateBody, CreateLinkBody, LinkParams, ListLinksQuery, UpdateLinkBody } from "../schemas";

export function linkRoutes(c: Container): FastifyPluginAsyncZod {
    const base = c.env.PUBLIC_BASE_URL;
    const tags = ["links"];

    return async (app) => {
        app.post(
            "/links",
            { schema: { tags, summary: "Créer un lien", body: CreateLinkBody, response: { 201: LinkResponse } } },
            async (req, reply) => {
                const { link, generatedWebhookSecret } = await c.useCases.createLink.execute(req.body);
                return reply.code(201).send(presentLink(link, base, { webhookSecret: generatedWebhookSecret }));
            },
        );

        app.post(
            "/links/bulk",
            { schema: { tags, summary: "Créer jusqu'à 100 liens", body: BulkCreateBody, response: { 207: BulkCreateResponse } } },
            async (req, reply) => {
                const results = [];
                for (const [index, input] of req.body.links.entries()) {
                    try {
                        const { link, generatedWebhookSecret } = await c.useCases.createLink.execute(input);
                        results.push({ index, ok: true, link: presentLink(link, base, { webhookSecret: generatedWebhookSecret }) });
                    } catch (err) {
                        if (!(err instanceof DomainError)) throw err;
                        results.push({ index, ok: false, error: { code: err.code, message: err.message } });
                    }
                }
                return reply.code(207).send({ results });
            },
        );

        app.get(
            "/links",
            { schema: { tags, summary: "Lister les liens (pagination par curseur)", querystring: ListLinksQuery, response: { 200: LinkPageResponse } } },
            async (req) => {
                const { q, ...rest } = req.query;
                const page = await c.repos.links.list({ ...rest, search: q });
                return { items: page.items.map((l) => presentLink(l, base)), nextCursor: page.nextCursor };
            },
        );

        app.get("/links/:ref", { schema: { tags, params: LinkParams, response: { 200: LinkResponse } } }, async (req) =>
            presentLink(await resolveLink(c.repos.links, req.params.ref), base),
        );

        app.patch(
            "/links/:ref",
            { schema: { tags, summary: "Modifier un lien (null efface un champ)", params: LinkParams, body: UpdateLinkBody, response: { 200: LinkResponse } } },
            async (req) => presentLink(await c.useCases.updateLink.execute(req.params.ref, req.body), base),
        );

        app.delete("/links/:ref", { schema: { tags, params: LinkParams } }, async (req, reply) => {
            const link = await resolveLink(c.repos.links, req.params.ref);
            await c.repos.links.delete(link.id);
            return reply.code(204).send();
        });
    };
}
