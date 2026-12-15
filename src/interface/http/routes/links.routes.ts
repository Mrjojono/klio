import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { resolveLink } from "../../../application/links/resolveLink";
import type { Container } from "../../../container";
import { roleAtLeast, type Principal } from "../../../domain/entities/Account";
import { DomainError, ForbiddenError } from "../../../domain/errors";
import { presentLink } from "../presenters";
import { BulkCreateResponse, LinkPageResponse, LinkResponse } from "../responses";
import { BulkCreateBody, CreateLinkBody, LinkParams, ListLinksQuery, UpdateLinkBody } from "../schemas";

/** Baisser ou relever la protection d'un lien est une décision d'admin (ADR-007). */
function checkSecurityOverride(p: Principal, body: { securityMode?: unknown }) {
    if (body.securityMode !== undefined && !roleAtLeast(p.role, "ADMIN")) {
        throw new ForbiddenError("Only admins change a link's security mode");
    }
}

export function linkRoutes(c: Container): FastifyPluginAsyncZod {
    const base = c.env.PUBLIC_BASE_URL;
    const tags = ["links"];

    return async (app) => {
        app.post(
            "/links",
            { schema: { tags, summary: "Create a link", body: CreateLinkBody, response: { 201: LinkResponse } } },
            async (req, reply) => {
                checkSecurityOverride(req.principal, req.body);
                const { link, generatedWebhookSecret } = await c.useCases.createLink.execute(req.body, req.principal);
                return reply.code(201).send(presentLink(link, base, { webhookSecret: generatedWebhookSecret }));
            },
        );

        app.post(
            "/links/bulk",
            { schema: { tags, summary: "Create up to 100 links", body: BulkCreateBody, response: { 207: BulkCreateResponse } } },
            async (req, reply) => {
                const results = [];
                for (const [index, input] of req.body.links.entries()) {
                    try {
                        checkSecurityOverride(req.principal, input);
                        const { link, generatedWebhookSecret } = await c.useCases.createLink.execute(input, req.principal);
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
            { schema: { tags, summary: "List links (cursor pagination)", querystring: ListLinksQuery, response: { 200: LinkPageResponse } } },
            async (req) => {
                const { q, ...rest } = req.query;
                const page = await c.repos.links.list({ ...rest, search: q, workspaceId: req.principal.workspaceId });
                return { items: page.items.map((l) => presentLink(l, base)), nextCursor: page.nextCursor };
            },
        );

        app.get("/links/:ref", { schema: { tags, params: LinkParams, response: { 200: LinkResponse } } }, async (req) =>
            presentLink(await resolveLink(c.repos.links, req.params.ref, req.principal), base),
        );

        app.patch(
            "/links/:ref",
            { schema: { tags, summary: "Update a link (null clears a field)", params: LinkParams, body: UpdateLinkBody, response: { 200: LinkResponse } } },
            async (req) => {
                checkSecurityOverride(req.principal, req.body);
                return presentLink(await c.useCases.updateLink.execute(req.params.ref, req.body, req.principal), base);
            },
        );

        app.delete("/links/:ref", { schema: { tags, params: LinkParams } }, async (req, reply) => {
            const link = await resolveLink(c.repos.links, req.params.ref, req.principal);
            await c.repos.links.delete(link.id);
            return reply.code(204).send();
        });
    };
}
