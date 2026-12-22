import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainView } from "../../../application/domains/CustomDomains";
import type { Container } from "../../../container";
import { DomainListResponse, DomainResponse } from "../responses";
import { HttpUrl, IdParams } from "../schemas";

const present = (d: DomainView) => ({
    id: d.id,
    hostname: d.hostname,
    verified: d.verified,
    verifiedAt: d.verifiedAt,
    lastCheckedAt: d.lastCheckedAt,
    lastError: d.lastError,
    rootRedirectUrl: d.rootRedirectUrl,
    createdAt: d.createdAt,
    dns: d.dns,
    https: d.https,
});

/** Domaines personnalisés du workspace (ADR-008). Lecture : VIEWER ; écriture : ADMIN. */
export function domainRoutes(c: Container): FastifyPluginAsyncZod {
    const tags = ["domains"];
    return async (app) => {
        app.get(
            "/domains",
            { schema: { tags, summary: "Custom domains of this workspace", response: { 200: DomainListResponse } } },
            async (req) => ({ items: (await c.domains.list(req.principal)).map(present) }),
        );

        app.post(
            "/domains",
            {
                schema: {
                    tags,
                    summary: "Add a custom domain; then create the TXT record and verify",
                    body: z.object({ hostname: z.string().min(3).max(253), rootRedirectUrl: HttpUrl.nullable().optional() }),
                    response: { 201: DomainResponse },
                },
                config: { role: "ADMIN" },
            },
            async (req, reply) => reply.code(201).send(present(await c.domains.add(req.principal, req.body))),
        );

        app.post(
            "/domains/:id/verify",
            { schema: { tags, summary: "Check the TXT record now", params: IdParams, response: { 200: DomainResponse } }, config: { role: "ADMIN" } },
            async (req) => present(await c.domains.verify(req.principal, req.params.id)),
        );

        app.patch(
            "/domains/:id",
            {
                schema: {
                    tags,
                    summary: "Where the domain root (/) redirects; null: 404",
                    params: IdParams,
                    body: z.object({ rootRedirectUrl: HttpUrl.nullable() }),
                    response: { 200: DomainResponse },
                },
                config: { role: "ADMIN" },
            },
            async (req) => present(await c.domains.update(req.principal, req.params.id, req.body)),
        );

        app.delete(
            "/domains/:id",
            { schema: { tags, summary: "Remove a domain no link uses any more", params: IdParams }, config: { role: "ADMIN" } },
            async (req, reply) => {
                await c.domains.remove(req.principal, req.params.id);
                return reply.code(204).send();
            },
        );
    };
}
