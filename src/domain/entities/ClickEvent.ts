import type { CityRisk, GuessedPositions } from "../geo";

/**
 * Type de réseau d'origine. `hosting` (centre de données) signale presque toujours un robot :
 * scanner de messagerie (Safe Links, Proofpoint…), aperçu de lien, crawler.
 */
export type NetworkType = "isp" | "mobile" | "hosting" | "proxy";

export type ClickEvent = {
    id: string;
    linkId: string;
    ip: string | null;
    ipHash: string | null;
    country: string | null;
    countryCode: string | null;
    city: string | null;
    region: string | null;
    /** Position approximative (IP), arrondie à 0,1°. */
    latitude: number | null;
    longitude: number | null;
    /** Risque que la ville soit fausse. */
    cityRisk: CityRisk | null;
    /** Position donnée par chaque base IP. */
    geoGuesses: GuessedPositions | null;
    timezone: string | null;
    asn: number | null;
    asOrg: string | null;
    network: NetworkType | null;
    language: string | null;
    userAgent: string;
    browser: string | null;
    browserVersion: string | null;
    os: string | null;
    osVersion: string | null;
    device: string | null;
    deviceModel: string | null;
    referer: string | null;
    refererHost: string | null;
    isBot: boolean;
    destinationUrl: string | null;
    variant: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    clickedAt: Date;
    enrichedAt: Date | null;
    anchorId: string | null;
    leafIndex: number | null;
    leafHash: string | null;
};

export type NewClickEvent = Omit<
    ClickEvent,
    "enrichedAt" | "anchorId" | "leafIndex" | "leafHash"
> & { enrichedAt?: Date | null };
