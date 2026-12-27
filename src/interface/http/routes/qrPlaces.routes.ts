import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Container } from "../../../container";
import { AccuracyResponse, QrPlacePageResponse, QrPlaceResponse } from "../responses";
import { AccuracyQuery, CampaignListQuery, QrPlaceBody, QrPlacePatch } from "../schemas";

const IdParams = z.object({ id: z.uuid() });
const DEFAULT_PERIOD_MS = 90 * 86_400_000;

/** Lieux où des QR codes sont posés. */
export function qrPlaceRoutes(c: Container): FastifyPluginAsyncZod {
    const places = c.qrPlaces;
    const tags = ["QR places"];
    return async (app) => {
        app.get(
            "/qr-places",
            { schema: { tags, summary: "Places with a QR code, with their links and clicks (cursor pagination)", querystring: CampaignListQuery, response: { 200: QrPlacePageResponse } } },
            async (req) => {
                const { q, ...page } = req.query;
                return places.list(req.principal, { ...page, search: q });
            },
        );
        app.post(
            "/qr-places",
            { schema: { tags, summary: "Add a place", body: QrPlaceBody, response: { 201: QrPlaceResponse } } },
            async (req, reply) => reply.code(201).send(await places.create(req.principal, req.body)),
        );
        app.get(
            "/qr-places/accuracy",
            {
                schema: {
                    tags,
                    summary: "How far each IP location database is from the real place of the QR codes (default: last 90 days)",
                    querystring: AccuracyQuery,
                    response: { 200: AccuracyResponse },
                },
            },
            async (req) => {
                const to = req.query.to ?? new Date();
                const from = req.query.from ?? new Date(to.getTime() - DEFAULT_PERIOD_MS);
                return { from, to, sources: c.geo.sources, items: await places.accuracy(req.principal, { from, to }) };
            },
        );
        app.get("/qr-places/:id", { schema: { tags, params: IdParams, response: { 200: QrPlaceResponse } } }, async (req) => places.get(req.principal, req.params.id));
        app.patch(
            "/qr-places/:id",
            { schema: { tags, summary: "Rename or move a place", params: IdParams, body: QrPlacePatch, response: { 200: QrPlaceResponse } } },
            async (req) => places.update(req.principal, req.params.id, req.body),
        );
        app.delete("/qr-places/:id", { schema: { tags, summary: "Delete a place (its links are kept)", params: IdParams } }, async (req, reply) => {
            await places.delete(req.principal, req.params.id);
            return reply.code(204).send();
        });
    };
}
