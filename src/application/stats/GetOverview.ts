import type { Area } from "../../domain/area";
import { DIMENSIONS, type AnalyticsFilters, type IClickAnalytics, type Interval } from "../../domain/analytics";
import { fillGaps, resolveRange } from "./GetLinkStats";

export type GetOverviewInput = {
    workspaceId: string;
    /** Restreint aux liens d'un dossier ou d'une campagne marketing. */
    folderId?: string;
    campaignId?: string;
    qrPlaceId?: string;
    linkId?: string;
    filters?: AnalyticsFilters;
    area?: Area;
    from?: Date;
    to?: Date;
    interval?: Interval;
    includeBots?: boolean;
    limit?: number;
    /** Fuseau des jours, semaines et mois. */
    tz?: string;
};

const DAY = 86_400_000;

/** Statistiques de tous les liens : tableau de bord et page Analytics de la console. */
export class GetOverviewUseCase {
    constructor(private readonly analytics: IClickAnalytics) {}

    async execute(input: GetOverviewInput, now = new Date()) {
        const { from, to, interval } = resolveRange(input.from ?? new Date(now.getTime() - 7 * DAY), input.to ?? now, input.interval);
        const range = { from, to, includeBots: input.includeBots ?? false, timeZone: input.tz };
        // Période précédente de même durée : sert aux variations (« +12 % »).
        const previous = { ...range, from: new Date(from.getTime() - (to.getTime() - from.getTime())), to: from };
        const limit = input.limit ?? 10;
        const scope = { workspaceId: input.workspaceId, folderId: input.folderId, campaignId: input.campaignId, qrPlaceId: input.qrPlaceId, linkId: input.linkId, filters: input.filters, area: input.area };

        const [summary, previousSummary, series, previousSeries, links, topLinks, breakdowns] = await Promise.all([
            this.analytics.summary(scope, range),
            this.analytics.summary(scope, previous),
            this.analytics.timeseries(scope, range, interval),
            this.analytics.timeseries(scope, previous, interval),
            this.analytics.linkStatusCounts(input.workspaceId),
            this.analytics.topLinks(scope, range, limit),
            this.analytics.breakdowns(scope, range, DIMENSIONS, limit),
        ]);

        const timeZone = this.analytics.seriesZone(scope, range, interval);

        return {
            range: { ...range, interval, timeZone },
            summary,
            previous: { clicks: previousSummary.clicks, uniqueVisitors: previousSummary.uniqueVisitors },
            source: summary.uniqueVisitorsEstimated ? ("daily" as const) : ("events" as const),
            timeseries: fillGaps(series, from, to, interval, timeZone),
            /** Même durée, juste avant : se superpose à `timeseries` par position. */
            previousTimeseries: fillGaps(previousSeries, previous.from, previous.to, interval, timeZone),
            links: {
                total: Object.values(links).reduce((n, c) => n + c, 0),
                active: links.ACTIVE ?? 0,
                disabled: links.DISABLED ?? 0,
                expired: links.EXPIRED ?? 0,
                blocked: links.BLOCKED ?? 0,
            },
            topLinks,
            breakdowns,
        };
    }
}
