export type AnalyticsRange = { from: Date; to: Date; includeBots: boolean };
export type Interval = "hour" | "day";

export const DIMENSIONS = [
    "country",
    "city",
    "browser",
    "os",
    "device",
    "refererHost",
    "variant",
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

export interface IClickAnalytics {
    summary(linkId: string, range: AnalyticsRange): Promise<AnalyticsSummary>;
    timeseries(linkId: string, range: AnalyticsRange, interval: Interval): Promise<TimeBucket[]>;
    breakdown(linkId: string, range: AnalyticsRange, dimension: Dimension, limit: number): Promise<BreakdownRow[]>;
    conversions(linkId: string, range: AnalyticsRange): Promise<ConversionTotals[]>;
}
