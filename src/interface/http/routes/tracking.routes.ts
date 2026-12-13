import { Readable } from "node:stream";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { CLICKS_CHANNEL } from "../../../application/clicks/ProcessClick";
import { resolveLink } from "../../../application/links/resolveLink";
import { clickView } from "../../../application/views";
import type { Container } from "../../../container";
import { presentConversion } from "../presenters";
import { ClickPageResponse, LinkStatsResponse } from "../responses";
import { ClicksQuery, ConversionBody, ConversionsQuery, EventsQuery, ExportQuery, LinkParams, StatsQuery } from "../schemas";

const CSV_COLUMNS = [
    "id",
    "clickedAt",
    "ip",
    "ipHash",
    "country",
    "countryCode",
    "city",
    "browser",
    "os",
    "device",
    "referer",
    "refererHost",
    "isBot",
    "destinationUrl",
    "variant",
    "anchored",
    "userAgent",
] as const;

function csvCell(value: unknown): string {
    if (value === null || value === undefined) return "";
    const s = String(value);
    // Échappement CSV + neutralisation des formules (injection dans Excel/Sheets).
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function trackingRoutes(c: Container): FastifyPluginAsyncZod {
    return async (app) => {
        app.get(
            "/links/:ref/stats",
            {
                schema: {
                    tags: ["analytics"],
                    summary: "Statistiques : totaux, série temporelle, répartitions, conversions, webhooks",
                    params: LinkParams,
                    querystring: StatsQuery,
                    response: { 200: LinkStatsResponse },
                },
            },
            async (req) =>
                c.useCases.getLinkStats.execute({
                    ref: req.params.ref,
                    from: req.query.from,
                    to: req.query.to,
                    interval: req.query.interval,
                    includeBots: req.query.includeBots,
                    breakdownLimit: req.query.limit,
                }),
        );

        app.get(
            "/links/:ref/clicks",
            {
                schema: {
                    tags: ["analytics"],
                    summary: "Journal détaillé des clics (plus récents d'abord)",
                    params: LinkParams,
                    querystring: ClicksQuery,
                    response: { 200: ClickPageResponse },
                },
            },
            async (req) => {
                const link = await resolveLink(c.repos.links, req.params.ref);
                const page = await c.repos.clicks.list(link.id, req.query);
                return { items: page.items.map(clickView), nextCursor: page.nextCursor };
            },
        );

        app.get(
            "/links/:ref/clicks.csv",
            {
                schema: {
                    tags: ["analytics"],
                    summary: "Export CSV de tous les clics",
                    params: LinkParams,
                    querystring: ExportQuery,
                },
            },
            async (req, reply) => {
                const link = await resolveLink(c.repos.links, req.params.ref);
                const clicks = c.repos.clicks;
                const query = req.query;

                async function* rows() {
                    yield `${CSV_COLUMNS.join(",")}\n`;
                    let cursor: string | undefined;
                    do {
                        const page = await clicks.list(link.id, { ...query, limit: 1_000, cursor });
                        for (const click of page.items) {
                            const view = clickView(click);
                            yield `${CSV_COLUMNS.map((col) => csvCell(view[col])).join(",")}\n`;
                        }
                        cursor = page.nextCursor ?? undefined;
                    } while (cursor);
                }

                return reply
                    .type("text/csv; charset=utf-8")
                    .header("content-disposition", `attachment; filename="klio-${link.code}-clicks.csv"`)
                    .send(Readable.from(rows()));
            },
        );

        app.get(
            "/events",
            {
                schema: {
                    tags: ["analytics"],
                    summary: "Flux temps réel des clics (Server-Sent Events)",
                    querystring: EventsQuery,
                },
            },
            async (req, reply) => {
                const linkId = req.query.link ? (await resolveLink(c.repos.links, req.query.link)).id : null;

                reply.hijack();
                const res = reply.raw;
                res.writeHead(200, {
                    "content-type": "text/event-stream",
                    "cache-control": "no-cache, no-transform",
                    connection: "keep-alive",
                    "x-accel-buffering": "no",
                });
                res.write("retry: 3000\n\n");

                const unsubscribe = await c.eventBus.subscribe(CLICKS_CHANNEL, (event) => {
                    if (linkId && event.linkId !== linkId) return;
                    res.write(`event: click\ndata: ${JSON.stringify(event)}\n\n`);
                });
                const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);

                req.raw.on("close", () => {
                    clearInterval(heartbeat);
                    void unsubscribe();
                });
            },
        );

        app.post(
            "/track/conversion",
            {
                schema: {
                    tags: ["conversions"],
                    summary: "Enregistrer une conversion (lead, vente) pour un clic",
                    body: ConversionBody,
                },
            },
            async (req, reply) => {
                const { conversion, created } = await c.useCases.trackConversion.execute(req.body);
                return reply.code(created ? 201 : 200).send(presentConversion(conversion));
            },
        );

        app.get(
            "/links/:ref/conversions",
            { schema: { tags: ["conversions"], params: LinkParams, querystring: ConversionsQuery } },
            async (req) => {
                const link = await resolveLink(c.repos.links, req.params.ref);
                const page = await c.repos.conversions.list(link.id, req.query);
                return { items: page.items.map(presentConversion), nextCursor: page.nextCursor };
            },
        );
    };
}
