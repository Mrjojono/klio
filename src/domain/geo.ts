import { distanceKm } from "./area";
import type { NetworkType } from "./entities/ClickEvent";

/** Bases d'adresses IP que Klio sait lire. */
export const GEO_SOURCES = ["dbip", "geolite2", "ip2location", "ipapi"] as const;
export type GeoSource = (typeof GEO_SOURCES)[number];

/** Ce qu'une base dit d'une adresse IP. */
export type GeoGuess = {
    source: GeoSource;
    countryCode: string | null;
    country: string | null;
    region: string | null;
    city: string | null;
    latitude: number | null;
    longitude: number | null;
    timezone: string | null;
    /** Rayon d'incertitude annoncé par la base (GeoLite2 seulement). */
    radiusKm: number | null;
};

/** Position donnée par chaque base, gardée avec le clic : [latitude, longitude]. */
export type GuessedPositions = Partial<Record<GeoSource, [number, number]>>;

/**
 * Risque que la ville soit fausse. `low` est volontairement rare : des bases d'accord entre elles
 * peuvent se tromper ensemble (elles placent souvent l'opérateur, pas le visiteur).
 */
export const CITY_RISKS = ["low", "medium", "high"] as const;
export type CityRisk = (typeof CITY_RISKS)[number];

/** Deux positions plus proches que cela désignent la même ville. */
export const SAME_CITY_KM = 50;

/** DB-IP ajoute le quartier : « Accra (Osu Klottey) » → « Accra ». */
export const cityName = (raw: string | null | undefined): string | null => raw?.replace(/\s*\([^()]*\)\s*$/, "").trim() || null;

type Located = GeoGuess & { latitude: number; longitude: number };
const isLocated = (g: GeoGuess): g is Located => g.latitude !== null && g.longitude !== null;

/** Le plus grand groupe selon `same` ; à égalité, celui de la base citée en premier. */
function largest<T>(items: T[], same: (a: T, b: T) => boolean): T[] {
    return items.map((a) => items.filter((b) => same(a, b))).reduce<T[]>((best, g) => (g.length > best.length ? g : best), []);
}

/**
 * Réunit les réponses de plusieurs bases : pays à la majorité, puis ville du groupe de bases le
 * plus nombreux dans ce pays. Sans majorité, la première base (ordre de configuration) l'emporte.
 */
export function combineGuesses(guesses: GeoGuess[], network: NetworkType | null) {
    const withCountry = guesses.filter((g) => g.countryCode !== null);
    const inCountry = largest(withCountry, (a, b) => a.countryCode === b.countryCode);
    const lead = inCountry[0] ?? null;
    const placed = inCountry.filter(isLocated).filter((g) => g.city !== null);
    const agreeing = largest(placed, (a, b) => distanceKm([a.longitude, a.latitude], [b.longitude, b.latitude]) <= SAME_CITY_KM);
    const chosen: GeoGuess | null = agreeing[0] ?? inCountry.find(isLocated) ?? lead;
    const located = guesses.filter(isLocated);
    return {
        countryCode: lead?.countryCode ?? null,
        country: lead?.country ?? null,
        region: chosen?.region ?? null,
        city: chosen?.city ?? null,
        latitude: chosen?.latitude ?? null,
        longitude: chosen?.longitude ?? null,
        timezone: chosen?.timezone ?? guesses.find((g) => g.timezone)?.timezone ?? null,
        cityRisk: chosen?.city ? cityRisk(guesses, agreeing, network) : null,
        guesses: located.length ? (Object.fromEntries(located.map((g) => [g.source, [g.latitude, g.longitude]])) as GuessedPositions) : null,
    };
}

function cityRisk(all: GeoGuess[], agreeing: GeoGuess[], network: NetworkType | null): CityRisk {
    // Réseau mobile, VPN ou hébergeur : l'adresse situe l'opérateur.
    if (network === "mobile" || network === "proxy" || network === "hosting") return "high";
    const answers = all.filter((g) => g.city !== null).length;
    if (answers > 1 && agreeing.length < 2) return "high";
    const radius = all.find((g) => g.radiusKm !== null)?.radiusKm ?? null;
    if (radius !== null && radius > 4 * SAME_CITY_KM) return "high";
    return answers > 1 && agreeing.length === answers && radius !== null && radius <= SAME_CITY_KM ? "low" : "medium";
}
