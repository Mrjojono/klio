import { Prisma, type PrismaClient } from "@prisma/client";
import {
    DIMENSIONS,
    type AnalyticsRange,
    type AnalyticsScope,
    type AnalyticsSummary,
    type ClickRow,
    type BreakdownRow,
    type ConversionRow,
    type ClickPlace,
    type ClickPlaces,
    type ConversionTotals,
    type Dimension,
    type IClickAnalytics,
    type IClickRollups,
    type Interval,
    type TimeBucket,
    type TopLinkRow,
} from "../../domain/analytics";
import { distanceKm } from "../../domain/area";
import { SAME_CITY_KM } from "../../domain/geo";
import { estimateVisitors } from "../../shared/visitorSketch";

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
    utmMedium: "utmMedium",
    utmCampaign: "utmCampaign",
    cityRisk: "cityRisk",
};

/**
 * Lieu d'un clic en une seule valeur (JSON), pour l'agréger comme une dimension :
 * [code pays, pays, latitude, longitude, ville], ou [code pays, pays] sans position.
 */
const PLACE = Prisma.raw(`CASE
    WHEN "latitude" IS NOT NULL AND "longitude" IS NOT NULL THEN jsonb_build_array("countryCode", "country", "latitude", "longitude", "city")::text
    WHEN "countryCode" IS NOT NULL THEN jsonb_build_array("countryCode", "country")::text
END`);
type PlaceValue = [string | null, string | null, number?, number?, (string | null)?];

const DAY_MS = 86_400_000;

/** Jour UTC (date seule) d'un instant. */
const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/**
 * Statistiques de clics. Deux sources :
 * - les clics bruts (ClickEvent) pour les périodes courtes, exacts à la seconde ;
 * - les agrégats quotidiens (ClickDaily, ClickDailyDimension) au-delà de `rollupAfterDays`,
 *   pour que les longues périodes restent rapides quel que soit le volume de clics.
 * Un filtre par dimension ou une zone de carte impose les clics bruts : les agrégats ne croisent pas les dimensions.
 */
export class PrismaClickAnalytics implements IClickAnalytics, IClickRollups {
    constructor(
        private readonly prisma: PrismaClient,
        private readonly rollupAfterDays = 31,
    ) {}

    /** Les longues périodes, au jour près, se lisent dans les agrégats. */
    private useRollups(scope: AnalyticsScope, range: AnalyticsRange, interval?: Interval): boolean {
        if (scope.filters && Object.values(scope.filters).some((v) => v !== undefined)) return false;
        if (scope.area) return false;
        if (interval === "hour") return false;
        return range.to.getTime() - range.from.getTime() > this.rollupAfterDays * DAY_MS;
    }

    /** Filtre de périmètre ; `alias` : préfixe de table éventuel. */
    private scope(scope: AnalyticsScope, alias = "") {
        const col = (name: string) => Prisma.raw(`${alias ? `${alias}.` : ""}"${name}"`);
        const parts = [Prisma.sql`${col("workspaceId")} = ${scope.workspaceId}`];
        if (scope.linkId) parts.push(Prisma.sql`${col("linkId")} = ${scope.linkId}`);
        if (scope.folderId) {
            parts.push(Prisma.sql`${col("linkId")} IN (SELECT "id" FROM "Link" WHERE "folderId" = ${scope.folderId})`);
        }
        if (scope.campaignId) {
            parts.push(
                Prisma.sql`${col("linkId")} IN (SELECT "linkId" FROM "MarketingCampaignLink" WHERE "campaignId" = ${scope.campaignId})`,
            );
        }
        if (scope.qrPlaceId) parts.push(Prisma.sql`${col("linkId")} IN (SELECT "id" FROM "Link" WHERE "qrPlaceId" = ${scope.qrPlaceId})`);
        parts.push(...this.filters(scope, alias));
        return Prisma.join(parts, " AND ");
    }

    /** Filtres par dimension, sur ClickEvent. */
    private filters(scope: AnalyticsScope, alias = ""): Prisma.Sql[] {
        const col = (name: string) => Prisma.raw(`${alias ? `${alias}.` : ""}"${name}"`);
        const area = scope.area
            ? [Prisma.sql`point(${col("longitude")}, ${col("latitude")}) <@ ${`(${scope.area.map(([lng, lat]) => `(${lng},${lat})`).join(",")})`}::polygon`]
            : [];
        const dimensions = DIMENSIONS.flatMap((d) => {
            const value = scope.filters?.[d];
            return value === undefined ? [] : [Prisma.sql`COALESCE(${Prisma.raw(`${alias ? `${alias}.` : ""}"${COLUMNS[d]}"`)}, 'unknown') = ${value}`];
        });
        return [...dimensions, ...area];
    }

    /**
     * Conversions de la période, avec leur clic (alias cv, l, c). Peu nombreuses : toujours lues
     * directement. Celles d'un clic classé robot comptent aussi : une vente reste une vente.
     */
    private converted(scope: AnalyticsScope, range: AnalyticsRange) {
        return Prisma.sql`"Conversion" cv JOIN "Link" l ON l."id" = cv."linkId" JOIN "ClickEvent" c ON c."id" = cv."clickId"
            WHERE ${Prisma.join([linkScope(scope), ...this.filters(scope, "c")], " AND ")}
              AND cv."createdAt" >= ${range.from} AND cv."createdAt" < ${range.to}`;
    }

    private events(scope: AnalyticsScope, range: AnalyticsRange, alias = "") {
        const col = (name: string) => Prisma.raw(`${alias ? `${alias}.` : ""}"${name}"`);
        return Prisma.sql`${this.scope(scope, alias)} AND ${col("clickedAt")} >= ${range.from} AND ${col("clickedAt")} < ${range.to}
            AND (${range.includeBots} OR NOT ${col("isBot")})`;
    }

    /** Jours couverts (bornes incluses) dans les agrégats. */
    private days(scope: AnalyticsScope, range: AnalyticsRange, alias = "") {
        const col = (name: string) => Prisma.raw(`${alias ? `${alias}.` : ""}"${name}"`);
        const last = new Date(range.to.getTime() - 1);
        return Prisma.sql`${this.scope(scope, alias)} AND ${col("day")} >= ${utcDay(range.from)}::date AND ${col("day")} <= ${utcDay(last)}::date`;
    }

    /**
     * Visiteurs uniques estimés depuis les agrégats, par clé : fusion des résumés HyperLogLog
     * (maximum par registre), donc un visiteur revenu plusieurs jours ou sur plusieurs liens
     * ne compte qu'une fois.
     */
    private async visitors(key: Prisma.Sql, where: Prisma.Sql, includeBots: boolean): Promise<Map<string, number>> {
        const rows = await this.prisma.$queryRaw<{ key: string; filled: number; inverse_sum: number }[]>`
            SELECT r.key, COUNT(*)::int AS filled, SUM(power(2::float8, -(r.entry % 64)))::float8 AS inverse_sum
            FROM (
                SELECT ${key} AS key, MAX(s.entry) AS entry
                FROM "ClickDaily" d
                CROSS JOIN LATERAL unnest(CASE WHEN ${includeBots} THEN d."humanSketch" || d."botSketch" ELSE d."humanSketch" END) AS s(entry)
                WHERE ${where}
                GROUP BY 1, s.entry / 64
            ) r
            GROUP BY r.key`;
        return new Map(rows.map((r) => [r.key, estimateVisitors(r.filled, r.inverse_sum)]));
    }

    async summary(scope: AnalyticsScope, range: AnalyticsRange): Promise<AnalyticsSummary> {
        if (this.useRollups(scope, range)) {
            const query = this.prisma.$queryRaw<
                { clicks: number; bot_clicks: number; first_day: Date | null; last_day: Date | null }[]
            >`
                SELECT
                    COALESCE(SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END), 0)::int AS clicks,
                    COALESCE(SUM("clicks" - "humanClicks"), 0)::int AS bot_clicks,
                    MIN("day") FILTER (WHERE (CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END) > 0) AS first_day,
                    MAX("day") FILTER (WHERE (CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END) > 0) AS last_day
                FROM "ClickDaily"
                WHERE ${this.days(scope, range)}`;
            const [[row], visitors] = await Promise.all([
                query,
                this.visitors(Prisma.sql`'all'`, this.days(scope, range, "d"), range.includeBots),
            ]);
            return {
                clicks: row?.clicks ?? 0,
                uniqueVisitors: visitors.get("all") ?? 0,
                uniqueVisitorsEstimated: true,
                botClicks: row?.bot_clicks ?? 0,
                firstClickAt: row?.first_day ?? null,
                lastClickAt: row?.last_day ?? null,
            };
        }
        const [row] = await this.prisma.$queryRaw<
            { clicks: number; unique_visitors: number; bot_clicks: number; first_click: Date | null; last_click: Date | null }[]
        >`
            SELECT
                COUNT(*) FILTER (WHERE ${range.includeBots} OR NOT "isBot")::int AS clicks,
                COUNT(DISTINCT "ipHash") FILTER (WHERE ${range.includeBots} OR NOT "isBot")::int AS unique_visitors,
                COUNT(*) FILTER (WHERE "isBot")::int AS bot_clicks,
                MIN("clickedAt") FILTER (WHERE ${range.includeBots} OR NOT "isBot") AS first_click,
                MAX("clickedAt") FILTER (WHERE ${range.includeBots} OR NOT "isBot") AS last_click
            FROM "ClickEvent"
            WHERE ${this.scope(scope)} AND "clickedAt" >= ${range.from} AND "clickedAt" < ${range.to}`;
        return {
            clicks: row?.clicks ?? 0,
            uniqueVisitors: row?.unique_visitors ?? 0,
            uniqueVisitorsEstimated: false,
            botClicks: row?.bot_clicks ?? 0,
            firstClickAt: row?.first_click ?? null,
            lastClickAt: row?.last_click ?? null,
        };
    }

    seriesZone(scope: AnalyticsScope, range: AnalyticsRange, interval: Interval): string {
        return this.useRollups(scope, range, interval) ? "UTC" : (range.timeZone ?? "UTC");
    }

    async timeseries(scope: AnalyticsScope, range: AnalyticsRange, interval: Interval): Promise<TimeBucket[]> {
        if (this.useRollups(scope, range, interval)) {
            const [buckets, visitors] = await Promise.all([
                this.prisma.$queryRaw<{ bucket: Date; clicks: number }[]>`
                    SELECT date_trunc(${interval}, "day"::timestamp) AS bucket,
                           SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END)::int AS clicks
                    FROM "ClickDaily"
                    WHERE ${this.days(scope, range)}
                    GROUP BY 1 ORDER BY 1`,
                this.visitors(
                    Prisma.sql`to_char(date_trunc(${interval}, d."day"::timestamp), 'YYYY-MM-DD')`,
                    this.days(scope, range, "d"),
                    range.includeBots,
                ),
            ]);
            return buckets.map((b) => ({ ...b, uniqueVisitors: visitors.get(b.bucket.toISOString().slice(0, 10)) ?? 0 }));
        }
        // "clickedAt" est en UTC sans fuseau ; les heures n'ont pas besoin du fuseau.
        const zone = interval === "hour" ? "UTC" : this.seriesZone(scope, range, interval);
        const bucket =
            zone === "UTC"
                ? Prisma.sql`date_trunc(${interval}, "clickedAt")`
                : Prisma.sql`date_trunc(${interval}, "clickedAt" AT TIME ZONE 'UTC', ${zone})`;
        const rows = await this.prisma.$queryRaw<{ bucket: Date; clicks: number; unique_visitors: number }[]>`
                SELECT ${bucket} AS bucket,
                       COUNT(*)::int AS clicks,
                       COUNT(DISTINCT "ipHash")::int AS unique_visitors
                FROM "ClickEvent"
                WHERE ${this.events(scope, range)}
                GROUP BY 1 ORDER BY 1`;
        return rows.map((r) => ({ bucket: r.bucket, clicks: r.clicks, uniqueVisitors: r.unique_visitors }));
    }

    async breakdown(scope: AnalyticsScope, range: AnalyticsRange, dimension: Dimension, limit: number, offset = 0): Promise<BreakdownRow[]> {
        if (this.useRollups(scope, range)) {
            return this.prisma.$queryRaw<BreakdownRow[]>`
                SELECT "value", SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END)::int AS clicks
                FROM "ClickDailyDimension"
                WHERE ${this.days(scope, range)} AND "dimension" = ${dimension}
                GROUP BY 1
                HAVING SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END) > 0
                ORDER BY 2 DESC, 1 LIMIT ${limit} OFFSET ${offset}`;
        }
        const column = Prisma.raw(`"${COLUMNS[dimension]}"`);
        return this.prisma.$queryRaw<BreakdownRow[]>`
            SELECT COALESCE(${column}, 'unknown') AS value, COUNT(*)::int AS clicks
            FROM "ClickEvent"
            WHERE ${this.events(scope, range)}
            GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${limit} OFFSET ${offset}`;
    }

    async breakdowns<D extends Dimension>(scope: AnalyticsScope, range: AnalyticsRange, dimensions: readonly D[], limit: number): Promise<Record<D, BreakdownRow[]>> {
        const rows = this.useRollups(scope, range)
            ? await this.prisma.$queryRaw<(BreakdownRow & { dimension: D })[]>`
                SELECT "dimension", "value", clicks FROM (
                    SELECT "dimension", "value", SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END)::int AS clicks,
                           ROW_NUMBER() OVER (PARTITION BY "dimension"
                               ORDER BY SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END) DESC, "value") AS rank
                    FROM "ClickDailyDimension"
                    WHERE ${this.days(scope, range)} AND "dimension" IN (${Prisma.join([...dimensions])})
                    GROUP BY 1, 2
                    HAVING SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END) > 0
                ) r WHERE rank <= ${limit} ORDER BY "dimension", rank`
            : await this.rawBreakdowns(scope, range, dimensions, limit);
        const out = Object.fromEntries(dimensions.map((d) => [d, [] as BreakdownRow[]])) as Record<D, BreakdownRow[]>;
        for (const { dimension, value, clicks } of rows) out[dimension].push({ value, clicks });
        return out;
    }

    /** GROUPING SETS : un seul parcours des clics pour toutes les dimensions. */
    private rawBreakdowns<D extends Dimension>(scope: AnalyticsScope, range: AnalyticsRange, dimensions: readonly D[], limit: number) {
        const name = (i: number) => Prisma.raw(`d${i}`);
        const list = (item: (d: D, i: number) => Prisma.Sql, sep = ", ") => Prisma.join(dimensions.map(item), sep);
        return this.prisma.$queryRaw<(BreakdownRow & { dimension: D })[]>`
            SELECT dimension, value, clicks FROM (
                SELECT g.*, ROW_NUMBER() OVER (PARTITION BY dimension ORDER BY clicks DESC, value) AS rank
                FROM (
                    SELECT CASE ${list((d, i) => Prisma.sql`WHEN GROUPING(${name(i)}) = 0 THEN ${d}`, " ")} END AS dimension,
                           COALESCE(${list((_, i) => Prisma.sql`${name(i)}`)}) AS value,
                           COUNT(*)::int AS clicks
                    FROM (
                        SELECT ${list((d, i) => Prisma.sql`COALESCE(${Prisma.raw(`"${COLUMNS[d]}"`)}, 'unknown') AS ${name(i)}`)}
                        FROM "ClickEvent" WHERE ${this.events(scope, range)}
                    ) c
                    GROUP BY GROUPING SETS (${list((_, i) => Prisma.sql`(${name(i)})`)})
                ) g
            ) r WHERE rank <= ${limit} ORDER BY dimension, rank`;
    }

    async places(scope: AnalyticsScope, range: AnalyticsRange, limit: number): Promise<ClickPlaces> {
        const counts = this.useRollups(scope, range)
            ? Prisma.sql`
                SELECT "value", SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END)::int AS clicks
                FROM "ClickDailyDimension" WHERE ${this.days(scope, range)} AND "dimension" = 'place' GROUP BY 1`
            : Prisma.sql`
                SELECT COALESCE(${PLACE}, 'unknown') AS value, COUNT(*)::int AS clicks
                FROM "ClickEvent" WHERE ${this.events(scope, range)} GROUP BY 1`;
        // « unknown » passe en premier : il ne prend la place d'aucun lieu.
        const rows = await this.prisma.$queryRaw<{ value: string; clicks: number; total: number }[]>`
            SELECT "value", clicks, (SUM(clicks) OVER ())::int AS total FROM (${counts}) c
            WHERE clicks > 0 ORDER BY ("value" = 'unknown') DESC, clicks DESC, "value" LIMIT ${limit + 2}`;
        const unlocated = rows[0]?.value === "unknown" ? rows[0].clicks : 0;
        const known = rows.filter((r) => r.value !== "unknown");
        return {
            places: sameCities(
                known.slice(0, limit).map(({ value, clicks }) => {
                    const [countryCode, country, latitude = null, longitude = null, city = null] = JSON.parse(value) as PlaceValue;
                    return { countryCode, country, city, latitude, longitude, clicks };
                }),
            ),
            located: (rows[0]?.total ?? 0) - unlocated,
            unlocated,
            hasMore: known.length > limit,
        };
    }

    async clickRows(scope: AnalyticsScope, range: AnalyticsRange, limit: number, after?: Pick<ClickRow, "id" | "clickedAt">): Promise<ClickRow[]> {
        const next = after ? Prisma.sql`AND (c."clickedAt", c."id") < (${after.clickedAt}, ${after.id})` : Prisma.empty;
        return this.prisma.$queryRaw<ClickRow[]>`
            SELECT c."id", c."clickedAt", l."code" AS link, c."country", c."region", c."city", c."latitude", c."longitude",
                   c."device", c."browser", c."os", c."language", c."asOrg", c."network", c."refererHost",
                   c."utmSource", c."utmMedium", c."utmCampaign", c."cityRisk", c."isBot"
            FROM "ClickEvent" c JOIN "Link" l ON l."id" = c."linkId"
            WHERE ${this.events(scope, range, "c")} ${next}
            ORDER BY c."clickedAt" DESC, c."id" DESC LIMIT ${limit}`;
    }

    async conversions(scope: AnalyticsScope, range: AnalyticsRange): Promise<ConversionTotals[]> {
        return this.prisma.$queryRaw<ConversionTotals[]>`
            SELECT cv."type"::text AS type, cv."currency", COUNT(*)::int AS count,
                   COALESCE(SUM(cv."amount"), 0)::float8 AS amount
            FROM ${this.converted(scope, range)}
            GROUP BY 1, 2 ORDER BY 1, 2`;
    }

    async conversionsBy(scope: AnalyticsScope, range: AnalyticsRange, dimension: Dimension, limit: number, offset = 0): Promise<ConversionRow[]> {
        const value = Prisma.raw(`COALESCE(c."${COLUMNS[dimension]}", 'unknown')`);
        const rows = await this.prisma.$queryRaw<Omit<ConversionRow, "clicks" | "revenue">[]>`
            SELECT ${value} AS value,
                   COUNT(*) FILTER (WHERE cv."type" = 'LEAD')::int AS leads,
                   COUNT(*) FILTER (WHERE cv."type" = 'SALE')::int AS sales,
                   COUNT(*) FILTER (WHERE cv."type" = 'CUSTOM')::int AS custom
            FROM ${this.converted(scope, range)}
            GROUP BY 1 ORDER BY sales DESC, leads DESC, custom DESC, 1 LIMIT ${limit} OFFSET ${offset}`;
        if (!rows.length) return [];
        // Montants et clics : seulement pour les valeurs de la page.
        const values = Prisma.join(rows.map((r) => r.value));
        const [money, clicks] = await Promise.all([
            this.prisma.$queryRaw<{ value: string; currency: string | null; amount: number }[]>`
                SELECT ${value} AS value, cv."currency", SUM(cv."amount")::float8 AS amount
                FROM ${this.converted(scope, range)} AND cv."type" = 'SALE' AND cv."amount" IS NOT NULL AND ${value} IN (${values})
                GROUP BY 1, 2 ORDER BY 3 DESC, 2`,
            this.useRollups(scope, range)
                ? this.prisma.$queryRaw<BreakdownRow[]>`
                    SELECT "value", SUM(CASE WHEN ${range.includeBots} THEN "clicks" ELSE "humanClicks" END)::int AS clicks
                    FROM "ClickDailyDimension"
                    WHERE ${this.days(scope, range)} AND "dimension" = ${dimension} AND "value" IN (${values}) GROUP BY 1`
                : this.prisma.$queryRaw<BreakdownRow[]>`
                    SELECT ${value} AS value, COUNT(*)::int AS clicks
                    FROM "ClickEvent" c WHERE ${this.events(scope, range, "c")} AND ${value} IN (${values}) GROUP BY 1`,
        ]);
        const clicksOf = new Map(clicks.map((c) => [c.value, c.clicks]));
        return rows.map((r) => ({
            ...r,
            clicks: clicksOf.get(r.value) ?? 0,
            revenue: money.filter((m) => m.value === r.value).map(({ currency, amount }) => ({ currency, amount })),
        }));
    }

    async topLinks(scope: AnalyticsScope, range: AnalyticsRange, limit: number, offset = 0): Promise<TopLinkRow[]> {
        if (this.useRollups(scope, range)) {
            const top = await this.prisma.$queryRaw<Omit<TopLinkRow, "uniqueVisitors">[]>`
                SELECT d."linkId", l."code", l."targetUrl",
                       SUM(CASE WHEN ${range.includeBots} THEN d."clicks" ELSE d."humanClicks" END)::int AS clicks
                FROM "ClickDaily" d JOIN "Link" l ON l."id" = d."linkId"
                WHERE ${this.days(scope, range, "d")}
                GROUP BY 1, 2, 3
                HAVING SUM(CASE WHEN ${range.includeBots} THEN d."clicks" ELSE d."humanClicks" END) > 0
                ORDER BY 4 DESC, 2 LIMIT ${limit} OFFSET ${offset}`;
            if (!top.length) return [];
            // Visiteurs : seulement pour les liens de la page.
            const onPage = Prisma.sql`${this.days(scope, range, "d")} AND d."linkId" IN (${Prisma.join(top.map((l) => l.linkId))})`;
            const visitors = await this.visitors(Prisma.sql`d."linkId"`, onPage, range.includeBots);
            return top.map((l) => ({ ...l, uniqueVisitors: visitors.get(l.linkId) ?? 0 }));
        }
        const rows = await this.prisma.$queryRaw<{ link_id: string; code: string; target_url: string; clicks: number; unique_visitors: number }[]>`
                SELECT c."linkId" AS link_id, l."code", l."targetUrl" AS target_url,
                       COUNT(*)::int AS clicks, COUNT(DISTINCT c."ipHash")::int AS unique_visitors
                FROM "ClickEvent" c JOIN "Link" l ON l."id" = c."linkId"
                WHERE ${this.events(scope, range, "c")}
                GROUP BY 1, 2, 3 ORDER BY 4 DESC, 2 LIMIT ${limit} OFFSET ${offset}`;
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

    /** Recalcule les agrégats d'un jour UTC (idempotent : remplace ceux du jour). */
    async rebuildDay(day: Date): Promise<void> {
        const start = utcDay(day);
        const end = new Date(start.getTime() + DAY_MS);
        const dims = Prisma.join(
            [...DIMENSIONS.map((d) => Prisma.sql`(${d}, c.${Prisma.raw(`"${COLUMNS[d]}"`)})`), Prisma.sql`('place', ${PLACE})`],
            ", ",
        );
        await this.prisma.$transaction([
            this.prisma.$executeRaw`DELETE FROM "ClickDaily" WHERE "day" = ${start}::date`,
            this.prisma.$executeRaw`DELETE FROM "ClickDailyDimension" WHERE "day" = ${start}::date`,
            this.prisma.$executeRaw`
                WITH clicks AS (
                    SELECT "linkId", "workspaceId", "isBot", "visitor_sketch_entry"("ipHash") AS entry
                    FROM "ClickEvent"
                    WHERE "clickedAt" >= ${start} AND "clickedAt" < ${end} AND "workspaceId" IS NOT NULL
                ), registers AS (
                    SELECT "linkId", "isBot", MAX(entry) AS entry
                    FROM clicks WHERE entry IS NOT NULL
                    GROUP BY "linkId", "isBot", entry / 64
                ), sketches AS (
                    SELECT "linkId",
                           array_agg(entry) FILTER (WHERE NOT "isBot") AS human,
                           array_agg(entry) FILTER (WHERE "isBot") AS bot
                    FROM registers GROUP BY "linkId"
                ), totals AS (
                    SELECT "linkId", MIN("workspaceId") AS "workspaceId",
                           COUNT(*)::int AS clicks, COUNT(*) FILTER (WHERE NOT "isBot")::int AS human_clicks
                    FROM clicks GROUP BY "linkId"
                )
                INSERT INTO "ClickDaily" ("day", "linkId", "workspaceId", "clicks", "humanClicks", "humanSketch", "botSketch")
                SELECT ${start}::date, t."linkId", t."workspaceId", t.clicks, t.human_clicks,
                       COALESCE(s.human, ARRAY[]::int[]), COALESCE(s.bot, ARRAY[]::int[])
                FROM totals t LEFT JOIN sketches s ON s."linkId" = t."linkId"`,
            this.prisma.$executeRaw`
                INSERT INTO "ClickDailyDimension" ("day", "linkId", "workspaceId", "dimension", "value", "clicks", "humanClicks")
                SELECT ${start}::date, c."linkId", MIN(c."workspaceId"), d.dimension, COALESCE(d.value, 'unknown'),
                       COUNT(*)::int, COUNT(*) FILTER (WHERE NOT c."isBot")::int
                FROM "ClickEvent" c
                CROSS JOIN LATERAL (VALUES ${dims}) AS d(dimension, value)
                WHERE c."clickedAt" >= ${start} AND c."clickedAt" < ${end} AND c."workspaceId" IS NOT NULL
                GROUP BY c."linkId", d.dimension, COALESCE(d.value, 'unknown')`,
        ]);
    }
}

/** Une ville connue sous plusieurs positions proches (quartiers, bases différentes) ne fait qu'un lieu, à la plus cliquée. */
function sameCities(places: ClickPlace[]): ClickPlace[] {
    const byName = new Map<string, ClickPlace[]>();
    for (const p of places) {
        const key = JSON.stringify([p.countryCode, p.city]);
        const known = byName.get(key) ?? [];
        const same = p.city === null ? undefined : known.find((k) => distanceKm([k.longitude!, k.latitude!], [p.longitude!, p.latitude!]) <= SAME_CITY_KM);
        if (same) same.clicks += p.clicks;
        else byName.set(key, [...known, { ...p }]);
    }
    return [...byName.values()].flat().sort((a, b) => b.clicks - a.clicks);
}

/** Périmètre sur la table Link (alias l) : conversions. */
function linkScope(scope: AnalyticsScope) {
    const parts = [Prisma.sql`l."workspaceId" = ${scope.workspaceId}`];
    if (scope.linkId) parts.push(Prisma.sql`l."id" = ${scope.linkId}`);
    if (scope.folderId) parts.push(Prisma.sql`l."folderId" = ${scope.folderId}`);
    if (scope.qrPlaceId) parts.push(Prisma.sql`l."qrPlaceId" = ${scope.qrPlaceId}`);
    if (scope.campaignId) {
        parts.push(Prisma.sql`l."id" IN (SELECT "linkId" FROM "MarketingCampaignLink" WHERE "campaignId" = ${scope.campaignId})`);
    }
    return Prisma.join(parts, " AND ");
}
