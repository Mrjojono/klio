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

/** `linkId` null : agrégat de tous les liens (tableau de bord). */
export type LinkScope = string | null;

export type TopLinkRow = { linkId: string; code: string; targetUrl: string; clicks: number; uniqueVisitors: number };

export interface IClickAnalytics {
    summary(linkId: LinkScope, range: AnalyticsRange): Promise<AnalyticsSummary>;
    timeseries(linkId: LinkScope, range: AnalyticsRange, interval: Interval): Promise<TimeBucket[]>;
    breakdown(linkId: LinkScope, range: AnalyticsRange, dimension: Dimension, limit: number): Promise<BreakdownRow[]>;
    conversions(linkId: LinkScope, range: AnalyticsRange): Promise<ConversionTotals[]>;
    topLinks(range: AnalyticsRange, limit: number): Promise<TopLinkRow[]>;
    linkStatusCounts(): Promise<Record<string, number>>;
}
