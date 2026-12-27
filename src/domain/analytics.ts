import type { Area } from "./area";
/** `timeZone` : fuseau demandé pour les jours, semaines et mois (défaut : UTC). */
export type AnalyticsRange = { from: Date; to: Date; includeBots: boolean; timeZone?: string };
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
    "cityRisk",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];
/** Lieu sur la carte. Sans coordonnées : pays seul (clic ancien, ou ville inconnue). */
export type ClickPlace = {
    countryCode: string | null;
    country: string | null;
    city: string | null;
    latitude: number | null;
    longitude: number | null;
    clicks: number;
};
export type ClickPlaces = {
    places: ClickPlace[];
    /** Clics situés au moins au pays, y compris ceux des lieux au-delà de la limite. */
    located: number;
    unlocated: number;
    hasMore: boolean;
};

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
export type Money = { currency: string | null; amount: number };
/**
 * Conversions amenées par une valeur (ex. « news.example »). Comptées à leur date, comme les
 * totaux ; `clicks` : clics de la même période. `revenue` : ventes seulement, une ligne par devise.
 */
export type ConversionRow = { value: string; clicks: number; leads: number; sales: number; custom: number; revenue: Money[] };
export type ConversionTotals = { type: string; count: number; currency: string | null; amount: number };

/**
 * Périmètre d'une statistique : toujours un workspace (isolation), restreint au besoin à un
 * lien, un dossier ou une campagne marketing, et filtré par dimension.
 */
export type AnalyticsScope = { workspaceId: string; linkId?: string; folderId?: string; campaignId?: string; qrPlaceId?: string; filters?: AnalyticsFilters; /** Clics situés dans ce polygone ; ceux sans position en sont exclus. */ area?: Area };

/** Un clic à exporter : ni IP, ni empreinte, ni user-agent complet. */
export type ClickRow = {
    id: string;
    clickedAt: Date;
    link: string;
    country: string | null;
    region: string | null;
    city: string | null;
    latitude: number | null;
    longitude: number | null;
    device: string | null;
    browser: string | null;
    os: string | null;
    language: string | null;
    asOrg: string | null;
    network: string | null;
    refererHost: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    cityRisk: string | null;
    isBot: boolean;
};

export type TopLinkRow = { linkId: string; code: string; targetUrl: string; clicks: number; uniqueVisitors: number };

export interface IClickAnalytics {
    summary(scope: AnalyticsScope, range: AnalyticsRange): Promise<AnalyticsSummary>;
    timeseries(scope: AnalyticsScope, range: AnalyticsRange, interval: Interval): Promise<TimeBucket[]>;
    /** Fuseau réellement appliqué par `timeseries` : les agrégats quotidiens sont en UTC. */
    seriesZone(scope: AnalyticsScope, range: AnalyticsRange, interval: Interval): string;
    breakdown(scope: AnalyticsScope, range: AnalyticsRange, dimension: Dimension, limit: number, offset?: number): Promise<BreakdownRow[]>;
    /** Premières valeurs de plusieurs dimensions, en une seule lecture des clics. */
    breakdowns<D extends Dimension>(scope: AnalyticsScope, range: AnalyticsRange, dimensions: readonly D[], limit: number): Promise<Record<D, BreakdownRow[]>>;
    /** Lieux des clics, les plus cliqués d'abord. */
    places(scope: AnalyticsScope, range: AnalyticsRange, limit: number): Promise<ClickPlaces>;
    /** Clics du plus récent au plus ancien ; `after` : dernier clic de la page précédente. */
    clickRows(scope: AnalyticsScope, range: AnalyticsRange, limit: number, after?: Pick<ClickRow, "id" | "clickedAt">): Promise<ClickRow[]>;
    conversions(scope: AnalyticsScope, range: AnalyticsRange): Promise<ConversionTotals[]>;
    /** Valeurs d'une dimension qui ont amené au moins une conversion, par ventes puis prospects. */
    conversionsBy(scope: AnalyticsScope, range: AnalyticsRange, dimension: Dimension, limit: number, offset?: number): Promise<ConversionRow[]>;
    topLinks(scope: AnalyticsScope, range: AnalyticsRange, limit: number, offset?: number): Promise<TopLinkRow[]>;
    linkStatusCounts(workspaceId: string): Promise<Record<string, number>>;
}

/** Agrégats quotidiens (ClickDaily, ClickDailyDimension) : recalcul d'un jour UTC. */
export interface IClickRollups {
    rebuildDay(day: Date): Promise<void>;
}
