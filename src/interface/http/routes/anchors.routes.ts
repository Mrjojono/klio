import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { anchorView } from "../../../application/anchors/Proofs";
import type { Container } from "../../../container";
import { NotFoundError } from "../../../domain/errors";
import { AnchorPageResponse, AnchorResponse, AuditPageResponse, AuditProofResponse, EvidenceResponse, QueuedResponse } from "../responses";
import { AuditQuery, EvidenceQuery, IdParams, LinkParams, PageQuery } from "../schemas";

export function anchorRoutes(c: Container): FastifyPluginAsyncZod {
    const tags = ["anchoring"];

    return async (app) => {
        app.get("/anchors", { schema: { tags, summary: "Anchoring batches (most recent first)", querystring: PageQuery, response: { 200: AnchorPageResponse } } }, async (req) => {
            const page = await c.repos.anchors.list(req.query);
            return { items: page.items.map((a) => anchorView(a, c.registry)), nextCursor: page.nextCursor };
        });

        app.get("/anchors/:id", { schema: { tags, params: IdParams, response: { 200: AnchorResponse } } }, async (req) => {
            const anchor = await c.repos.anchors.findById(req.params.id);
            if (!anchor) throw new NotFoundError("Anchor");
            return anchorView(anchor, c.registry);
        });

        app.post(
            "/anchors/run",
            { schema: { tags, summary: "Run an anchoring batch now (otherwise: ANCHOR_CRON)", response: { 202: QueuedResponse } }, config: { platform: true } },
            async (_req, reply) => {
                await c.jobs.enqueue("anchor.run", { trigger: "manual" });
                return reply.code(202).send({ queued: true as const });
            },
        );

        app.get(
            "/audit",
            {
                schema: {
                    tags: ["audit"],
                    summary: "Security audit log (anchored with clicks)",
                    querystring: AuditQuery,
                    response: { 200: AuditPageResponse },
                },
            },
            async (req) => {
                const page = await c.repos.audit.list({
                    ...req.query,
                    workspaceId: req.principal.workspaceId,
                    includePlatform: req.principal.superAdmin,
                });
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
                    summary: "Proof that a security decision is logged and unaltered (with on-chain check)",
                    params: IdParams,
                    response: { 200: AuditProofResponse },
                },
            },
            async (req) => c.useCases.getAuditProof.execute(req.params.id, {
                workspaceId: req.principal.workspaceId,
                includePlatform: req.principal.superAdmin,
            }),
        );

        app.get(
            "/links/:ref/evidence",
            {
                schema: {
                    tags,
                    summary: "Evidence report of a link: history and clicks with their proofs (klio-evidence/v1)",
                    params: LinkParams,
                    querystring: EvidenceQuery,
                    response: { 200: EvidenceResponse },
                },
            },
            async (req) => c.useCases.evidenceReport.execute(req.principal, req.params.ref, req.query),
        );

        app.get(
            "/clicks/:id/proof",
            { schema: { tags, summary: "Inclusion proof of a click (with on-chain check)", params: IdParams } },
            async (req) => c.useCases.getClickProof.execute(req.params.id, req.principal),
        );
    };
}
