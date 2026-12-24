import {
    DIMENSIONS,
    type BreakdownRow,
    type Dimension,
    type IClickAnalytics,
    type Interval,
    type TimeBucket,
} from "../../domain/analytics";
import { BusinessRuleError } from "../../domain/errors";
import type { ILinkRepository, IWebhookRepository } from "../../domain/repositories";
import { localDay, startOfDay } from "../../shared/timeZone";
import { resolveLink } from "../links/resolveLink";

export type GetLinkStatsInput = {
    ref: string;
    workspaceId: string;
    from?: Date;
    to?: Date;
    interval?: Interval;
    includeBots?: boolean;
    breakdownLimit?: number;
    tz?: string;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_BUCKETS = 2_000;

/** Début de l'intervalle (UTC) ; les semaines commencent le lundi, comme date_trunc. */
export function truncate(date: Date, interval: Interval): Date {
    const d = new Date(date);
    d.setUTCMinutes(0, 0, 0);
    if (interval === "hour") return d;
    d.setUTCHours(0);
    if (interval === "week") d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    if (interval === "month") d.setUTCDate(1);
    return d;
}

function next(date: Date, interval: Interval): Date {
    const d = new Date(date);
    if (interval === "hour") d.setUTCHours(d.getUTCHours() + 1);
    else if (interval === "day") d.setUTCDate(d.getUTCDate() + 1);
    else if (interval === "week") d.setUTCDate(d.getUTCDate() + 7);
    else d.setUTCMonth(d.getUTCMonth() + 1);
    return d;
}

/** Complète les intervalles sans clic avec des zéros ; `to` est exclu. */
export function fillGaps(rows: TimeBucket[], from: Date, to: Date, interval: Interval, timeZone = "UTC"): TimeBucket[] {
    if (timeZone !== "UTC" && interval !== "hour") return fillLocal(rows, from, to, interval, timeZone);
    const byTime = new Map(rows.map((r) => [r.bucket.getTime(), r]));
    const out: TimeBucket[] = [];
    for (let t = truncate(from, interval); t.getTime() < to.getTime(); t = next(t, interval)) {
        out.push(byTime.get(t.getTime()) ?? { bucket: new Date(t), clicks: 0, uniqueVisitors: 0 });
    }
    return out;
}

/** Même chose sur les jours d'un fuseau : on avance de date en date, pas d'instant en instant. */
function fillLocal(rows: TimeBucket[], from: Date, to: Date, interval: Interval, timeZone: string): TimeBucket[] {
    const byDay = new Map(rows.map((r) => [localDay(r.bucket, timeZone), r]));
    const out: TimeBucket[] = [];
    // Les dates sont manipulées comme des jours UTC : seul `startOfDay` les replace dans le fuseau.
    let day = truncate(new Date(`${localDay(from, timeZone)}T00:00:00Z`), interval);
    for (;;) {
        const key = day.toISOString().slice(0, 10);
        const start = startOfDay(key, timeZone);
        if (start.getTime() >= to.getTime()) return out;
        out.push(byDay.get(key) ?? { bucket: start, clicks: 0, uniqueVisitors: 0 });
        day = next(day, interval);
    }
}

/**
 * Valide la période et choisit l'intervalle : heure jusqu'à 3 jours, jour jusqu'à 120 jours,
 * semaine jusqu'à 2 ans, mois au-delà (un graphique lisible garde quelques centaines de points).
 */
export function resolveRange(from: Date, to: Date, requested?: Interval) {
    if (from >= to) throw new BusinessRuleError("INVALID_RANGE", "from must be before to");
    const span = to.getTime() - from.getTime();
    const auto: Interval = span <= 3 * DAY ? "hour" : span <= 120 * DAY ? "day" : span <= 730 * DAY ? "week" : "month";
    let interval: Interval = requested ?? auto;
    const size = { hour: HOUR, day: DAY, week: 7 * DAY, month: 30 * DAY } as const;
    if (span / size[interval] > MAX_BUCKETS) interval = auto;
    if (span / size[interval] > MAX_BUCKETS) {
        throw new BusinessRuleError("RANGE_TOO_LARGE", `At most ${MAX_BUCKETS} buckets`);
    }
    return { from, to, interval };
}

export class GetLinkStatsUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly analytics: IClickAnalytics,
        private readonly webhooks: IWebhookRepository,
    ) {}

    async execute(input: GetLinkStatsInput, now = new Date()) {
        const link = await resolveLink(this.links, input.ref, { workspaceId: input.workspaceId });

        const { from, to, interval } = resolveRange(input.from ?? link.createdAt, input.to ?? now, input.interval);
        const range = { from, to, includeBots: input.includeBots ?? false, timeZone: input.tz };
        const limit = input.breakdownLimit ?? 10;
        const scope = { workspaceId: link.workspaceId, linkId: link.id };

        const [summary, series, conversions, webhooks, breakdowns] = await Promise.all([
            this.analytics.summary(scope, range),
            this.analytics.timeseries(scope, range, interval),
            this.analytics.conversions(scope, range),
            this.webhooks.statsByLink(link.id),
            this.analytics.breakdowns(scope, range, DIMENSIONS, limit),
        ]);

        const leads = conversions.filter((c) => c.type === "LEAD").reduce((n, c) => n + c.count, 0);
        const sales = conversions.filter((c) => c.type === "SALE").reduce((n, c) => n + c.count, 0);

        const timeZone = this.analytics.seriesZone(scope, range, interval);

        return {
            link: {
                id: link.id,
                code: link.code,
                status: link.status,
                clickCount: link.clickCount,
                maxClicks: link.maxClicks,
                clicksRemaining: link.clicksRemaining,
                createdAt: link.createdAt,
            },
            range: { ...range, interval, timeZone },
            summary,
            timeseries: fillGaps(series, from, to, interval, timeZone),
            breakdowns,
            conversions: {
                totals: conversions,
                leads,
                sales,
                leadRate: summary.uniqueVisitors ? leads / summary.uniqueVisitors : 0,
                saleRate: summary.uniqueVisitors ? sales / summary.uniqueVisitors : 0,
            },
            webhooks,
        };
    }
}
