export type AnalyticsRange = { from: Date; to: Date; includeBots: boolean };
export const INTERVALS = ["hour", "day", "week", "month"] as const;
export type Interval = (typeof INTERVALS)[number];

export const DIMENSIONS = [
    "country",
    "city",
    "region",
    "browser",
    "os",
    "device",
    "refererHost",
    "variant",
    "language",
    "asOrg",
    "network",
    "utmSource",
    "utmMedium",
    "utmCampaign",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];
/** Une valeur par dimension, cumulées (ET). « unknown » : donnée absente. */
export type AnalyticsFilters = Partial<Record<Dimension, string>>;

export type AnalyticsSummary = {
    clicks: number;
    uniqueVisitors: number;
    /**
     * Visiteurs uniques estimés : sur une longue période, ils viennent de résumés
     * HyperLogLog quotidiens fusionnés (erreur d'environ 2 %), pas d'un comptage exact.
     */
    uniqueVisitorsEstimated: boolean;
    botClicks: number;
    firstClickAt: Date | null;
    lastClickAt: Date | null;
};

export type TimeBucket = { bucket: Date; clicks: number; uniqueVisitors: number };
export type BreakdownRow = { value: string; clicks: number };
export type ConversionTotals = { type: string; count: number; currency: string | null; amount: number };

/**
 * Périmètre d'une statistique : toujours un workspace (isolation), restreint au besoin à un
 * lien, un dossier ou une campagne marketing, et filtré par dimension.
 */
export type AnalyticsScope = { workspaceId: string; linkId?: string; folderId?: string; campaignId?: string; filters?: AnalyticsFilters };

export type TopLinkRow = { linkId: string; code: string; targetUrl: string; clicks: number; uniqueVisitors: number };

export interface IClickAnalytics {
    summary(scope: AnalyticsScope, range: AnalyticsRange): Promise<AnalyticsSummary>;
    timeseries(scope: AnalyticsScope, range: AnalyticsRange, interval: Interval): Promise<TimeBucket[]>;
    breakdown(scope: AnalyticsScope, range: AnalyticsRange, dimension: Dimension, limit: number, offset?: number): Promise<BreakdownRow[]>;
    /** Premières valeurs de plusieurs dimensions, en une seule lecture des clics. */
    breakdowns<D extends Dimension>(scope: AnalyticsScope, range: AnalyticsRange, dimensions: readonly D[], limit: number): Promise<Record<D, BreakdownRow[]>>;
    /** Ne tient pas compte de `scope.filters`. */
    conversions(scope: AnalyticsScope, range: AnalyticsRange): Promise<ConversionTotals[]>;
    topLinks(scope: AnalyticsScope, range: AnalyticsRange, limit: number, offset?: number): Promise<TopLinkRow[]>;
    linkStatusCounts(workspaceId: string): Promise<Record<string, number>>;
}

/** Agrégats quotidiens (ClickDaily, ClickDailyDimension) : recalcul d'un jour UTC. */
export interface IClickRollups {
    rebuildDay(day: Date): Promise<void>;
}
