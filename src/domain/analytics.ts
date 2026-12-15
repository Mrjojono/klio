export type AnalyticsRange = { from: Date; to: Date; includeBots: boolean };
export type Interval = "hour" | "day";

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
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export type AnalyticsSummary = {
    clicks: number;
    uniqueVisitors: number;
    botClicks: number;
    firstClickAt: Date | null;
    lastClickAt: Date | null;
};

export type TimeBucket = { bucket: Date; clicks: number; uniqueVisitors: number };
export type BreakdownRow = { value: string; clicks: number };
export type ConversionTotals = { type: string; count: number; currency: string | null; amount: number };

/** Un lien, ou tous les liens d'un workspace (tableau de bord). */
export type LinkScope = { linkId: string } | { workspaceId: string };

export type TopLinkRow = { linkId: string; code: string; targetUrl: string; clicks: number; uniqueVisitors: number };

export interface IClickAnalytics {
    summary(linkId: LinkScope, range: AnalyticsRange): Promise<AnalyticsSummary>;
    timeseries(linkId: LinkScope, range: AnalyticsRange, interval: Interval): Promise<TimeBucket[]>;
    breakdown(linkId: LinkScope, range: AnalyticsRange, dimension: Dimension, limit: number): Promise<BreakdownRow[]>;
    conversions(linkId: LinkScope, range: AnalyticsRange): Promise<ConversionTotals[]>;
    topLinks(workspaceId: string, range: AnalyticsRange, limit: number): Promise<TopLinkRow[]>;
    linkStatusCounts(workspaceId: string): Promise<Record<string, number>>;
}
