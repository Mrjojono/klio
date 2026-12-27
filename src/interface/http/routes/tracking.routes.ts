import { Readable } from "node:stream";
import { csvCell, csvLine } from "../csv";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { CLICKS_CHANNEL } from "../../../application/clicks/ProcessClick";
import { matchesLive } from "../../../application/clicks/liveFilter";
import { resolveLink } from "../../../application/links/resolveLink";
import { clickView } from "../../../application/views";
import type { Container } from "../../../container";
import { presentConversion } from "../presenters";
import { BreakdownPageResponse, ClickPageResponse, ConversionPageResponse, ConversionsByResponse, LinkStatsResponse, OverviewResponse, PlacesResponse, TopLinkPageResponse } from "../responses";
import { DIMENSIONS, type AnalyticsFilters } from "../../../domain/analytics";
import type { Area } from "../../../domain/area";
import { resolveRange } from "../../../application/stats/GetLinkStats";
import { AnalyticsExportQuery, BreakdownExportQuery, BreakdownQuery, ClicksQuery, ConversionBody, ConversionsQuery, EventsQuery, ExportQuery, LinkParams, OverviewQuery, PlacesQuery, StatsQuery, TopLinksQuery } from "../schemas";

const CSV_COLUMNS = [
    "id",
    "clickedAt",
    "ip",
    "ipHash",
    "country",
    "countryCode",
    "city",
    "region",
    "cityRisk",
    "timezone",
    "asn",
    "asOrg",
    "network",
    "language",
    "browser",
    "browserVersion",
    "os",
    "osVersion",
    "device",
    "deviceModel",
    "referer",
    "refererHost",
    "isBot",
    "destinationUrl",
    "variant",
    "utmSource",
    "utmMedium",
    "utmCampaign",
    "anchored",
    "userAgent",
] as const;


/** Export des clics de plusieurs liens : rien qui identifie un visiteur (ni IP, ni empreinte, ni user-agent). */
const CLICK_ROW_COLUMNS = ["clickedAt", "link", "country", "region", "city", "latitude", "longitude", "device", "browser", "os", "language", "asOrg", "network", "refererHost", "utmSource", "utmMedium", "utmCampaign", "cityRisk", "isBot"] as const;
const MAX_EXPORTED_CLICKS = 100_000;

const WEEK_MS = 7 * 86_400_000;

/** Période d'une requête de statistiques (7 derniers jours par défaut), validée. */
type ScopeQuery = AnalyticsFilters & { folderId?: string; campaignId?: string; linkId?: string; qrPlaceId?: string; area?: Area };

/** Périmètre d'une requête : toujours le workspace de l'appelant, puis dossier, campagne, lien et filtres. */
function analyticsScope(workspaceId: string, q: ScopeQuery) {
    const filters: AnalyticsFilters = {};
    for (const d of DIMENSIONS) if (q[d] !== undefined) filters[d] = q[d];
    return { workspaceId, folderId: q.folderId, campaignId: q.campaignId, linkId: q.linkId, qrPlaceId: q.qrPlaceId, filters, area: q.area };
}

function statsRange(q: { from?: Date; to?: Date; includeBots: boolean }) {
    const to = q.to ?? new Date();
    const { from } = resolveRange(q.from ?? new Date(to.getTime() - WEEK_MS), to);
    return { from, to, includeBots: q.includeBots };
}

export function trackingRoutes(c: Container): FastifyPluginAsyncZod {
    return async (app) => {
        app.get(
            "/overview",
            {
                schema: {
                    tags: ["stats"],
                    summary: "All links: totals, time series, top links, breakdowns (default: last 7 days)",
                    querystring: OverviewQuery,
                    response: { 200: OverviewResponse },
                },
            },
            async (req) =>
                c.useCases.getOverview.execute({
                    ...analyticsScope(req.principal.workspaceId, req.query),
                    from: req.query.from,
                    to: req.query.to,
                    interval: req.query.interval,
                    includeBots: req.query.includeBots,
                    limit: req.query.limit,
                    tz: req.query.tz,
                }),
        );

        app.get(
            "/analytics/breakdown",
            {
                schema: {
                    tags: ["stats"],
                    summary: "Every value of one dimension, page by page (default: last 7 days)",
                    querystring: BreakdownQuery,
                    response: { 200: BreakdownPageResponse },
                },
            },
            async (req) => {
                const { dimension, limit, offset } = req.query;
                const range = statsRange(req.query);
                const rows = await c.repos.analytics.breakdown(
                    analyticsScope(req.principal.workspaceId, req.query),
                    range,
                    dimension,
                    limit + 1,
                    offset,
                );
                return { dimension, items: rows.slice(0, limit), hasMore: rows.length > limit };
            },
        );

        app.get(
            "/analytics/breakdown.csv",
            { schema: { tags: ["stats"], summary: "One dimension as CSV (first 10,000 values)", querystring: BreakdownExportQuery } },
            async (req, reply) => {
                const { dimension } = req.query;
                const rows = await c.repos.analytics.breakdown(analyticsScope(req.principal.workspaceId, req.query), statsRange(req.query), dimension, 10_000);
                return reply
                    .type("text/csv; charset=utf-8")
                    .header("content-disposition", `attachment; filename="klio-${dimension}.csv"`)
                    .send(csvLine([dimension, "clicks"]) + rows.map((r) => csvLine([r.value, r.clicks])).join(""));
            },
        );

        app.get(
            "/analytics/conversions",
            {
                schema: {
                    tags: ["stats"],
                    summary: "Which sources bring leads and sales: conversions by dimension of the click, page by page",
                    querystring: BreakdownQuery,
                    response: { 200: ConversionsByResponse },
                },
            },
            async (req) => {
                const { dimension, limit, offset } = req.query;
                const scope = analyticsScope(req.principal.workspaceId, req.query);
                const range = statsRange(req.query);
                const [totals, rows] = await Promise.all([
                    c.repos.analytics.conversions(scope, range),
                    c.repos.analytics.conversionsBy(scope, range, dimension, limit + 1, offset),
                ]);
                const count = (type: string) => totals.filter((t) => t.type === type).reduce((n, t) => n + t.count, 0);
                return {
                    dimension,
                    totals: {
                        leads: count("LEAD"),
                        sales: count("SALE"),
                        custom: count("CUSTOM"),
                        revenue: totals.filter((t) => t.type === "SALE" && t.amount).map(({ currency, amount }) => ({ currency, amount })),
                    },
                    items: rows.slice(0, limit),
                    hasMore: rows.length > limit,
                };
            },
        );

        app.get(
            "/analytics/places",
            {
                schema: {
                    tags: ["stats"],
                    summary: "Where clicks come from, for a map: approximate position from the IP address",
                    querystring: PlacesQuery,
                    response: { 200: PlacesResponse },
                },
            },
            async (req) => ({
                ...(await c.repos.analytics.places(analyticsScope(req.principal.workspaceId, req.query), statsRange(req.query), req.query.limit)),
                sources: c.geo.sources,
            }),
        );

        app.get(
            "/analytics/places.csv",
            { schema: { tags: ["stats"], summary: "Places of the clicks as CSV (first 10,000)", querystring: AnalyticsExportQuery } },
            async (req, reply) => {
                const { places } = await c.repos.analytics.places(analyticsScope(req.principal.workspaceId, req.query), statsRange(req.query), 10_000);
                return reply
                    .type("text/csv; charset=utf-8")
                    .header("content-disposition", 'attachment; filename="klio-places.csv"')
                    .send(csvLine(["country", "countryCode", "city", "latitude", "longitude", "clicks"]) + places.map((p) => csvLine([p.country, p.countryCode, p.city, p.latitude, p.longitude, p.clicks])).join(""));
            },
        );

        app.get(
            "/analytics/clicks.csv",
            { schema: { tags: ["stats"], summary: "Clicks across links as CSV, newest first (up to 100,000), without IP address or visitor identifier", querystring: AnalyticsExportQuery } },
            async (req, reply) => {
                const scope = analyticsScope(req.principal.workspaceId, req.query);
                const range = statsRange(req.query);
                const page = 1_000;
                async function* rows() {
                    yield csvLine([...CLICK_ROW_COLUMNS]);
                    let after: { id: string; clickedAt: Date } | undefined;
                    for (let sent = 0; sent < MAX_EXPORTED_CLICKS; sent += page) {
                        const items = await c.repos.analytics.clickRows(scope, range, page, after);
                        if (items.length) yield items.map((r) => csvLine(CLICK_ROW_COLUMNS.map((k) => r[k]))).join("");
                        if (items.length < page) return;
                        after = items.at(-1);
                    }
                }
                return reply.type("text/csv; charset=utf-8").header("content-disposition", 'attachment; filename="klio-clicks.csv"').send(Readable.from(rows()));
            },
        );

        app.get(
            "/analytics/top-links",
            {
                schema: {
                    tags: ["stats"],
                    summary: "Links ranked by clicks, page by page (default: last 7 days)",
                    querystring: TopLinksQuery,
                    response: { 200: TopLinkPageResponse },
                },
            },
            async (req) => {
                const { limit, offset } = req.query;
                const rows = await c.repos.analytics.topLinks(
                    analyticsScope(req.principal.workspaceId, req.query),
                    statsRange(req.query),
                    limit + 1,
                    offset,
                );
                return { items: rows.slice(0, limit), hasMore: rows.length > limit };
            },
        );

        app.get(
            "/links/:ref/stats",
            {
                schema: {
                    tags: ["analytics"],
                    summary: "Statistics: totals, time series, breakdowns, conversions, webhooks",
                    params: LinkParams,
                    querystring: StatsQuery,
                    response: { 200: LinkStatsResponse },
                },
            },
            async (req) =>
                c.useCases.getLinkStats.execute({
                    ref: req.params.ref,
                    workspaceId: req.principal.workspaceId,
                    from: req.query.from,
                    to: req.query.to,
                    interval: req.query.interval,
                    includeBots: req.query.includeBots,
                    breakdownLimit: req.query.limit,
                    tz: req.query.tz,
                }),
        );

        app.get(
            "/links/:ref/clicks",
            {
                schema: {
                    tags: ["analytics"],
                    summary: "Detailed click log (most recent first)",
                    params: LinkParams,
                    querystring: ClicksQuery,
                    response: { 200: ClickPageResponse },
                },
            },
            async (req) => {
                const link = await resolveLink(c.repos.links, req.params.ref, req.principal);
                const page = await c.repos.clicks.list(link.id, req.query);
                return { items: page.items.map(clickView), nextCursor: page.nextCursor };
            },
        );

        app.get(
            "/links/:ref/clicks.csv",
            {
                schema: {
                    tags: ["analytics"],
                    summary: "CSV export of all clicks",
                    params: LinkParams,
                    querystring: ExportQuery,
                },
            },
            async (req, reply) => {
                const link = await resolveLink(c.repos.links, req.params.ref, req.principal);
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
                    summary: "Real-time click stream (Server-Sent Events)",
                    querystring: EventsQuery,
                },
            },
            async (req, reply) => {
                const { link, includeBots } = req.query;
                const { folderId, campaignId, qrPlaceId, ...scope } = analyticsScope(req.principal.workspaceId, req.query);
                const linkId = link ? (await resolveLink(c.repos.links, link, req.principal)).id : scope.linkId;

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
                    if (!matchesLive(event, { ...scope, linkId, includeBots })) return;
                    const send = () => void (res.destroyed || res.write(`event: click\ndata: ${JSON.stringify(event)}\n\n`));
                    if (!folderId && !campaignId && !qrPlaceId) return send();
                    c.repos.links
                        .isInGroups(event.linkId, { folderId, campaignId, qrPlaceId })
                        .then((inside) => inside && send())
                        .catch((err) => req.log.warn({ err }, "live click filter failed"));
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
                    summary: "Record a conversion (lead, sale) for a click",
                    body: ConversionBody,
                },
            },
            async (req, reply) => {
                const { conversion, created } = await c.useCases.trackConversion.execute(req.body, req.principal);
                return reply.code(created ? 201 : 200).send(presentConversion(conversion));
            },
        );

        app.get(
            "/links/:ref/conversions",
            { schema: { tags: ["conversions"], summary: "Conversions of a link", params: LinkParams, querystring: ConversionsQuery, response: { 200: ConversionPageResponse } } },
            async (req) => {
                const link = await resolveLink(c.repos.links, req.params.ref, req.principal);
                const page = await c.repos.conversions.list(link.id, req.query);
                return { items: page.items.map(presentConversion), nextCursor: page.nextCursor };
            },
        );
    };
}
