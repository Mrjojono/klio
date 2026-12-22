import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { resolveLink } from "../../../application/links/resolveLink";
import type { Container } from "../../../container";
import { roleAtLeast, type Principal } from "../../../domain/entities/Account";
import { DomainError, ForbiddenError } from "../../../domain/errors";
import { Readable } from "node:stream";
import { actorOf } from "../../../application/links/linkHistory";
import { csvLine } from "../csv";
import { presentLink, shortUrlOf } from "../presenters";
import { BulkCreateResponse, LinkPageResponse, LinkResponse } from "../responses";
import { BulkCreateBody, CreateLinkBody, LinkExportQuery, LinkParams, ListLinksQuery, UpdateLinkBody } from "../schemas";

const EXPORT_COLUMNS = ["code", "shortUrl", "targetUrl", "title", "tags", "folder", "status", "clicks", "maxClicks", "expiresAt", "createdAt"];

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
            // Historique : la suppression reste au journal d'audit, avec son auteur.
            await c.audit.record(
                "link.deleted",
                { type: "link", id: link.id, workspaceId: link.workspaceId },
                { code: link.code, targetUrl: link.targetUrl, clickCount: link.clickCount, ...actorOf(req.principal) },
            );
            return reply.code(204).send();
        });

        app.get(
            "/links/export.csv",
            {
                schema: {
                    tags,
                    summary: "Export links as CSV (same filters as the list), with their click counts",
                    querystring: LinkExportQuery,
                    produces: ["text/csv"],
                },
            },
            async (req, reply) => {
                const { q, ...filters } = req.query;
                const workspaceId = req.principal.workspaceId;
                const folders = new Map((await c.linkGroups.listFolders(req.principal)).map((f) => [f.id, f.name]));
                const links = c.repos.links;

                async function* rows() {
                    yield csvLine(EXPORT_COLUMNS);
                    let cursor: string | undefined;
                    do {
                        const page = await links.list({ ...filters, search: q, workspaceId, limit: 100, cursor });
                        for (const l of page.items) {
                            yield csvLine([
                                l.code,
                                shortUrlOf(l, base),
                                l.targetUrl,
                                l.title,
                                l.tags,
                                l.folderId ? folders.get(l.folderId) : null,
                                l.status,
                                l.clickCount,
                                l.maxClicks,
                                l.expiresAt,
                                l.createdAt,
                            ]);
                        }
                        cursor = page.nextCursor ?? undefined;
                    } while (cursor);
                }

                return reply
                    .type("text/csv; charset=utf-8")
                    .header("content-disposition", 'attachment; filename="klio-links.csv"')
                    .send(Readable.from(rows()));
            },
        );
    };
}
