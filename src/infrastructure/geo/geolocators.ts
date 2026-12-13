import maxmind, { type CityResponse, type Reader } from "maxmind";
import type { GeoData } from "../../domain/repositories";
import type { IGeoLocator } from "../../domain/services";
import { isPrivateIp } from "../security/WebhookUrlPolicy";

function isPublic(ip: string): boolean {
    try {
        return !isPrivateIp(ip);
    } catch {
        return false;
    }
}

export class NoopGeoLocator implements IGeoLocator {
    async lookup(): Promise<GeoData | null> {
        return null;
    }
    lookupSync(): GeoData | null {
        return null;
    }
}

/**
 * Base GeoLite2 locale : aucune IP envoyée à un tiers, lookup en microsecondes,
 * donc utilisable directement dans la redirection (routage par pays).
 */
export class MaxMindGeoLocator implements IGeoLocator {
    private constructor(private readonly reader: Reader<CityResponse>) {}

    static async open(path: string): Promise<MaxMindGeoLocator> {
        return new MaxMindGeoLocator(await maxmind.open<CityResponse>(path));
    }

    lookupSync(ip: string): GeoData | null {
        if (!isPublic(ip)) return null;
        const res = this.reader.get(ip);
        if (!res) return null;
        return {
            country: res.country?.names.en ?? null,
            countryCode: res.country?.iso_code ?? null,
            city: res.city?.names.en ?? null,
        };
    }

    async lookup(ip: string): Promise<GeoData | null> {
        return this.lookupSync(ip);
    }
}

/**
 * ip-api.com (gratuit, HTTP, 45 req/min, usage non commercial).
 * Pratique en développement ; préférer MaxMind en production.
 */
export class IpApiGeoLocator implements IGeoLocator {
    lookupSync(): GeoData | null {
        return null;
    }

    async lookup(ip: string): Promise<GeoData | null> {
        if (!isPublic(ip)) return null;
        const res = await fetch(
            `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,countryCode,city`,
            { signal: AbortSignal.timeout(5_000) },
        );
        if (res.status === 429) throw new Error("ip-api rate limit reached");
        if (!res.ok) throw new Error(`ip-api responded ${res.status}`);
        const data = (await res.json()) as {
            status: string;
            country?: string;
            countryCode?: string;
            city?: string;
        };
        if (data.status !== "success") return null;
        return {
            country: data.country ?? null,
            countryCode: data.countryCode ?? null,
            city: data.city ?? null,
        };
    }
}
