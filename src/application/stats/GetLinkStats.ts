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
import { resolveLink } from "../links/resolveLink";

export type GetLinkStatsInput = {
    ref: string;
    workspaceId: string;
    from?: Date;
    to?: Date;
    interval?: Interval;
    includeBots?: boolean;
    breakdownLimit?: number;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_BUCKETS = 2_000;

function truncate(date: Date, interval: Interval): Date {
    const d = new Date(date);
    d.setUTCMinutes(0, 0, 0);
    if (interval === "day") d.setUTCHours(0);
    return d;
}

/** Complète les intervalles sans clic avec des zéros. */
export function fillGaps(rows: TimeBucket[], from: Date, to: Date, interval: Interval): TimeBucket[] {
    const step = interval === "hour" ? HOUR : DAY;
    const byTime = new Map(rows.map((r) => [r.bucket.getTime(), r]));
    const out: TimeBucket[] = [];
    for (let t = truncate(from, interval).getTime(); t <= to.getTime(); t += step) {
        out.push(byTime.get(t) ?? { bucket: new Date(t), clicks: 0, uniqueVisitors: 0 });
    }
    return out;
}

/** Valide la période et choisit l'intervalle (heure si ≤ 3 jours, sinon jour). */
export function resolveRange(from: Date, to: Date, requested?: Interval) {
    if (from >= to) throw new BusinessRuleError("INVALID_RANGE", "from must be before to");
    const span = to.getTime() - from.getTime();
    let interval: Interval = requested ?? (span <= 3 * DAY ? "hour" : "day");
    if (interval === "hour" && span / HOUR > MAX_BUCKETS) interval = "day";
    if (span / (interval === "hour" ? HOUR : DAY) > MAX_BUCKETS) {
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
        const range = { from, to, includeBots: input.includeBots ?? false };
        const limit = input.breakdownLimit ?? 10;
        const scope = { linkId: link.id };

        const [summary, series, conversions, webhooks, ...breakdowns] = await Promise.all([
            this.analytics.summary(scope, range),
            this.analytics.timeseries(scope, range, interval),
            this.analytics.conversions(scope, range),
            this.webhooks.statsByLink(link.id),
            ...DIMENSIONS.map((d) => this.analytics.breakdown(scope, range, d, limit)),
        ]);

        const leads = conversions.filter((c) => c.type === "LEAD").reduce((n, c) => n + c.count, 0);
        const sales = conversions.filter((c) => c.type === "SALE").reduce((n, c) => n + c.count, 0);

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
            range: { ...range, interval },
            summary,
            timeseries: fillGaps(series, from, to, interval),
            breakdowns: Object.fromEntries(DIMENSIONS.map((d, i) => [d, breakdowns[i]])) as Record<
                Dimension,
                BreakdownRow[]
            >,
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
