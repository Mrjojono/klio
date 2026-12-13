import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { anchorView } from "../../../application/anchors/Proofs";
import type { Container } from "../../../container";
import { NotFoundError } from "../../../domain/errors";
import { AuditPageResponse } from "../responses";
import { AuditQuery, IdParams, PageQuery } from "../schemas";

export function anchorRoutes(c: Container): FastifyPluginAsyncZod {
    const tags = ["anchoring"];

    return async (app) => {
        app.get("/anchors", { schema: { tags, querystring: PageQuery } }, async (req) => {
            const page = await c.repos.anchors.list(req.query);
            return { items: page.items.map((a) => anchorView(a, c.registry)), nextCursor: page.nextCursor };
        });

        app.get("/anchors/:id", { schema: { tags, params: IdParams } }, async (req) => {
            const anchor = await c.repos.anchors.findById(req.params.id);
            if (!anchor) throw new NotFoundError("Anchor");
            return anchorView(anchor, c.registry);
        });

        app.post(
            "/anchors/run",
            { schema: { tags, summary: "Lancer un lot d'ancrage maintenant (sinon : ANCHOR_CRON)" } },
            async (_req, reply) => {
                await c.jobs.enqueue("anchor.run", { trigger: "manual" });
                return reply.code(202).send({ queued: true });
            },
        );

        app.get(
            "/audit",
            {
                schema: {
                    tags: ["audit"],
                    summary: "Journal d'audit de sécurité (ancré avec les clics)",
                    querystring: AuditQuery,
                    response: { 200: AuditPageResponse },
                },
            },
            async (req) => {
                const page = await c.repos.audit.list(req.query);
                return {
                    items: page.items.map((e) => ({
                        id: e.id,
                        kind: e.kind,
                        subjectType: e.subjectType,
                        subjectId: e.subjectId,
                        occurredAt: e.occurredAt,
                        payload: e.payload,
                        payloadDigest: e.payloadDigest,
                        anchored: e.anchorId != null,
                        anchorId: e.anchorId,
                    })),
                    nextCursor: page.nextCursor,
                };
            },
        );

        app.get(
            "/audit/:id/proof",
            {
                schema: {
                    tags: ["audit"],
                    summary: "Preuve qu'une décision de sécurité est journalisée et intacte (et vérification on-chain)",
                    params: IdParams,
                },
            },
            async (req) => c.useCases.getAuditProof.execute(req.params.id),
        );

        app.get(
            "/clicks/:id/proof",
            { schema: { tags, summary: "Preuve d'inclusion d'un clic (et vérification on-chain)", params: IdParams } },
            async (req) => c.useCases.getClickProof.execute(req.params.id),
        );
    };
}
