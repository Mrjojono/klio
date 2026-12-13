import { Prisma, type PrismaClient } from "@prisma/client";
import type {
    AnalyticsRange,
    AnalyticsSummary,
    BreakdownRow,
    ConversionTotals,
    Dimension,
    IClickAnalytics,
    Interval,
    TimeBucket,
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
};

export class PrismaClickAnalytics implements IClickAnalytics {
    constructor(private readonly prisma: PrismaClient) {}

    private where(linkId: string, range: AnalyticsRange) {
        return Prisma.sql`"linkId" = ${linkId}
            AND "clickedAt" >= ${range.from} AND "clickedAt" < ${range.to}
            AND (${range.includeBots} OR NOT "isBot")`;
    }

    async summary(linkId: string, range: AnalyticsRange): Promise<AnalyticsSummary> {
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
            WHERE "linkId" = ${linkId} AND "clickedAt" >= ${range.from} AND "clickedAt" < ${range.to}`;
        return {
            clicks: row?.clicks ?? 0,
            uniqueVisitors: row?.unique_visitors ?? 0,
            botClicks: row?.bot_clicks ?? 0,
            firstClickAt: row?.first_click ?? null,
            lastClickAt: row?.last_click ?? null,
        };
    }

    async timeseries(linkId: string, range: AnalyticsRange, interval: Interval): Promise<TimeBucket[]> {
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
        linkId: string,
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

    async conversions(linkId: string, range: AnalyticsRange): Promise<ConversionTotals[]> {
        const rows = await this.prisma.$queryRaw<
            { type: string; count: number; currency: string | null; amount: number }[]
        >`
            SELECT "type"::text AS type, "currency", COUNT(*)::int AS count,
                   COALESCE(SUM("amount"), 0)::int AS amount
            FROM "Conversion"
            WHERE "linkId" = ${linkId} AND "createdAt" >= ${range.from} AND "createdAt" < ${range.to}
            GROUP BY 1, 2 ORDER BY 1, 2`;
        return rows;
    }
}
