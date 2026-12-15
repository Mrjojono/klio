import { Prisma, type PrismaClient } from "@prisma/client";
import type {
    AnalyticsRange,
    AnalyticsSummary,
    BreakdownRow,
    ConversionTotals,
    Dimension,
    IClickAnalytics,
    Interval,
    LinkScope,
    TimeBucket,
    TopLinkRow,
} from "../../domain/analytics";

/** Colonnes autorisées : jamais de nom de colonne venant directement de la requête. */
const COLUMNS: Record<Dimension, string> = {
    country: "country",
    city: "city",
    browser: "browser",
    os: "os",
    device: "device",
    refererHost: "refererHost",
    variant: "variant",
    region: "region",
    language: "language",
    asOrg: "asOrg",
    network: "network",
    utmSource: "utmSource",
};

export class PrismaClickAnalytics implements IClickAnalytics {
    constructor(private readonly prisma: PrismaClient) {}

    private scope(scope: LinkScope) {
        return "linkId" in scope
            ? Prisma.sql`"linkId" = ${scope.linkId} AND`
            : Prisma.sql`"linkId" IN (SELECT "id" FROM "Link" WHERE "workspaceId" = ${scope.workspaceId}) AND`;
    }

    private where(linkId: LinkScope, range: AnalyticsRange) {
        return Prisma.sql`${this.scope(linkId)} "clickedAt" >= ${range.from} AND "clickedAt" < ${range.to}
            AND (${range.includeBots} OR NOT "isBot")`;
    }

    async summary(linkId: LinkScope, range: AnalyticsRange): Promise<AnalyticsSummary> {
        const [row] = await this.prisma.$queryRaw<
            {
                clicks: number;
                unique_visitors: number;
                bot_clicks: number;
                first_click: Date | null;
                last_click: Date | null;
            }[]
        >`
            SELECT
                COUNT(*) FILTER (WHERE ${range.includeBots} OR NOT "isBot")::int AS clicks,
                COUNT(DISTINCT "ipHash") FILTER (WHERE ${range.includeBots} OR NOT "isBot")::int AS unique_visitors,
                COUNT(*) FILTER (WHERE "isBot")::int AS bot_clicks,
                MIN("clickedAt") FILTER (WHERE ${range.includeBots} OR NOT "isBot") AS first_click,
                MAX("clickedAt") FILTER (WHERE ${range.includeBots} OR NOT "isBot") AS last_click
            FROM "ClickEvent"
            WHERE ${this.scope(linkId)} "clickedAt" >= ${range.from} AND "clickedAt" < ${range.to}`;
        return {
            clicks: row?.clicks ?? 0,
            uniqueVisitors: row?.unique_visitors ?? 0,
            botClicks: row?.bot_clicks ?? 0,
            firstClickAt: row?.first_click ?? null,
            lastClickAt: row?.last_click ?? null,
        };
    }

    async timeseries(linkId: LinkScope, range: AnalyticsRange, interval: Interval): Promise<TimeBucket[]> {
        const rows = await this.prisma.$queryRaw<{ bucket: Date; clicks: number; unique_visitors: number }[]>`
            SELECT date_trunc(${interval}, "clickedAt") AS bucket,
                   COUNT(*)::int AS clicks,
                   COUNT(DISTINCT "ipHash")::int AS unique_visitors
            FROM "ClickEvent"
            WHERE ${this.where(linkId, range)}
            GROUP BY 1 ORDER BY 1`;
        return rows.map((r) => ({ bucket: r.bucket, clicks: r.clicks, uniqueVisitors: r.unique_visitors }));
    }

    async breakdown(
        linkId: LinkScope,
        range: AnalyticsRange,
        dimension: Dimension,
        limit: number,
    ): Promise<BreakdownRow[]> {
        const column = Prisma.raw(`"${COLUMNS[dimension]}"`);
        const rows = await this.prisma.$queryRaw<{ value: string; clicks: number }[]>`
            SELECT COALESCE(${column}, 'unknown') AS value, COUNT(*)::int AS clicks
            FROM "ClickEvent"
            WHERE ${this.where(linkId, range)}
            GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${limit}`;
        return rows;
    }

    async conversions(linkId: LinkScope, range: AnalyticsRange): Promise<ConversionTotals[]> {
        const rows = await this.prisma.$queryRaw<
            { type: string; count: number; currency: string | null; amount: number }[]
        >`
            SELECT "type"::text AS type, "currency", COUNT(*)::int AS count,
                   COALESCE(SUM("amount"), 0)::int AS amount
            FROM "Conversion"
            WHERE ${this.scope(linkId)} "createdAt" >= ${range.from} AND "createdAt" < ${range.to}
            GROUP BY 1, 2 ORDER BY 1, 2`;
        return rows;
    }

    async topLinks(workspaceId: string, range: AnalyticsRange, limit: number): Promise<TopLinkRow[]> {
        const rows = await this.prisma.$queryRaw<
            { link_id: string; code: string; target_url: string; clicks: number; unique_visitors: number }[]
        >`
            SELECT c."linkId" AS link_id, l."code", l."targetUrl" AS target_url,
                   COUNT(*)::int AS clicks, COUNT(DISTINCT c."ipHash")::int AS unique_visitors
            FROM "ClickEvent" c JOIN "Link" l ON l."id" = c."linkId"
            WHERE l."workspaceId" = ${workspaceId}
              AND c."clickedAt" >= ${range.from} AND c."clickedAt" < ${range.to}
              AND (${range.includeBots} OR NOT c."isBot")
            GROUP BY 1, 2, 3 ORDER BY 4 DESC, 2 LIMIT ${limit}`;
        return rows.map((r) => ({
            linkId: r.link_id,
            code: r.code,
            targetUrl: r.target_url,
            clicks: r.clicks,
            uniqueVisitors: r.unique_visitors,
        }));
    }

    async linkStatusCounts(workspaceId: string): Promise<Record<string, number>> {
        const rows = await this.prisma.$queryRaw<{ status: string; count: number }[]>`
            SELECT "status"::text AS status, COUNT(*)::int AS count FROM "Link"
            WHERE "workspaceId" = ${workspaceId} GROUP BY 1`;
        return Object.fromEntries(rows.map((r) => [r.status, r.count]));
    }
}
