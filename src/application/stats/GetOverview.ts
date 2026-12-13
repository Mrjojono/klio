import type { IClickAnalytics, Interval } from "../../domain/analytics";
import { fillGaps, resolveRange } from "./GetLinkStats";

export type GetOverviewInput = { from?: Date; to?: Date; interval?: Interval; includeBots?: boolean; limit?: number };

const DAY = 86_400_000;
const OVERVIEW_DIMENSIONS = ["country", "device", "browser", "os", "refererHost", "language", "asOrg", "network"] as const;

/** Statistiques de tous les liens : tableau de bord et page Analytics de la console. */
export class GetOverviewUseCase {
    constructor(private readonly analytics: IClickAnalytics) {}

    async execute(input: GetOverviewInput, now = new Date()) {
        const { from, to, interval } = resolveRange(input.from ?? new Date(now.getTime() - 7 * DAY), input.to ?? now, input.interval);
        const range = { from, to, includeBots: input.includeBots ?? false };
        // Période précédente de même durée : sert aux variations (« +12 % »).
        const previous = { ...range, from: new Date(from.getTime() - (to.getTime() - from.getTime())), to: from };
        const limit = input.limit ?? 10;

        const [summary, previousSummary, series, links, topLinks, ...breakdowns] = await Promise.all([
            this.analytics.summary(null, range),
            this.analytics.summary(null, previous),
            this.analytics.timeseries(null, range, interval),
            this.analytics.linkStatusCounts(),
            this.analytics.topLinks(range, limit),
            ...OVERVIEW_DIMENSIONS.map((d) => this.analytics.breakdown(null, range, d, limit)),
        ]);

        return {
            range: { ...range, interval },
            summary,
            previous: { clicks: previousSummary.clicks, uniqueVisitors: previousSummary.uniqueVisitors },
            timeseries: fillGaps(series, from, to, interval),
            links: {
                total: Object.values(links).reduce((n, c) => n + c, 0),
                active: links.ACTIVE ?? 0,
                disabled: links.DISABLED ?? 0,
                expired: links.EXPIRED ?? 0,
                blocked: links.BLOCKED ?? 0,
            },
            topLinks,
            breakdowns: Object.fromEntries(OVERVIEW_DIMENSIONS.map((d, i) => [d, breakdowns[i]!])) as Record<
                (typeof OVERVIEW_DIMENSIONS)[number],
                { value: string; clicks: number }[]
            >,
        };
    }
}
