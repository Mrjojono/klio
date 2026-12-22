import maxmind, { type AsnResponse, type CityResponse, type Reader } from "maxmind";
import type { NetworkType } from "../../domain/entities/ClickEvent";
import type { GeoData } from "../../domain/repositories";
import type { IGeoLocator } from "../../domain/services";
import { isPrivateIp } from "../security/WebhookUrlPolicy";
import type { DetectionRules } from "../../domain/security/rules";
import { networkFromOrg } from "./network";

export function isPublicIp(ip: string): boolean {
    try {
        return !isPrivateIp(ip);
    } catch {
        return false;
    }
}

/**
 * Position arrondie à 0,1° (environ 11 km) : une IP ne situe pas mieux qu'une ville,
 * et Klio ne garde pas plus précis que nécessaire.
 */
export function coordinates(latitude: number | undefined, longitude: number | undefined) {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return { latitude: null, longitude: null };
    const round = (n: number) => Math.round(n * 10) / 10 + 0; // + 0 : pas de -0
    return { latitude: round(latitude!), longitude: round(longitude!) };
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
 * Bases MMDB locales (MaxMind GeoLite2 ou DB-IP Lite, même format) : aucune IP envoyée à un tiers,
 * lookup en microsecondes, donc utilisable dans la redirection (routage par pays).
 * La base ASN, facultative, donne le réseau d'origine (FAI, entreprise, hébergeur).
 */
export class MaxMindGeoLocator implements IGeoLocator {
    private constructor(
        private readonly city: Reader<CityResponse>,
        private readonly asn: Reader<AsnResponse> | null,
        /** Fragments d'opérateurs en vigueur (règles de détection, modifiables à chaud). */
        private readonly networks: () => DetectionRules["networks"],
    ) {}

    static async open(cityPath: string, asnPath: string | undefined, networks: () => DetectionRules["networks"]): Promise<MaxMindGeoLocator> {
        const [city, asn] = await Promise.all([
            maxmind.open<CityResponse>(cityPath),
            asnPath ? maxmind.open<AsnResponse>(asnPath) : Promise.resolve(null),
        ]);
        return new MaxMindGeoLocator(city, asn, networks);
    }

    lookupSync(ip: string): GeoData | null {
        if (!isPublicIp(ip)) return null;
        const res = this.city.get(ip);
        const as = this.asn?.get(ip) ?? null;
        if (!res && !as) return null;
        const asOrg = as?.autonomous_system_organization ?? null;
        return {
            country: res?.country?.names.en ?? null,
            countryCode: res?.country?.iso_code ?? null,
            city: res?.city?.names.en ?? null,
            region: res?.subdivisions?.[0]?.names.en ?? null,
            ...coordinates(res?.location?.latitude, res?.location?.longitude),
            timezone: res?.location?.time_zone ?? null,
            asn: as?.autonomous_system_number ?? null,
            asOrg,
            network: asOrg ? networkFromOrg(asOrg, this.networks()) : null,
        };
    }

    async lookup(ip: string): Promise<GeoData | null> {
        return this.lookupSync(ip);
    }
}

type IpApiResponse = {
    status: string;
    message?: string;
    query?: string;
    country?: string;
    countryCode?: string;
    regionName?: string;
    city?: string;
    lat?: number;
    lon?: number;
    timezone?: string;
    as?: string;
    asname?: string;
    org?: string;
    isp?: string;
    mobile?: boolean;
    proxy?: boolean;
    hosting?: boolean;
};

const IP_API_FIELDS = "status,message,query,country,countryCode,regionName,city,lat,lon,timezone,as,asname,org,isp,mobile,proxy,hosting";

function ipApiNetwork(data: IpApiResponse): NetworkType | null {
    if (data.hosting) return "hosting";
    if (data.proxy) return "proxy";
    if (data.mobile) return "mobile";
    return data.isp || data.as ? "isp" : null;
}

/**
 * ip-api.com (gratuit, HTTP, 45 req/min, usage non commercial).
 * Donne aussi le réseau (ASN, hébergeur, mobile, proxy). Pratique en développement ;
 * en production, préférer une base locale (`bun run geo:download`).
 */
export class IpApiGeoLocator implements IGeoLocator {
    lookupSync(): GeoData | null {
        return null;
    }

    async lookup(ip: string): Promise<GeoData | null> {
        if (!isPublicIp(ip)) return null;
        const data = await IpApiGeoLocator.fetch(ip);
        if (data.status !== "success") return null;
        const asn = data.as ? Number(/^AS(\d+)/.exec(data.as)?.[1]) || null : null;
        return {
            country: data.country ?? null,
            countryCode: data.countryCode ?? null,
            city: data.city ?? null,
            region: data.regionName ?? null,
            ...coordinates(data.lat, data.lon),
            timezone: data.timezone ?? null,
            asn,
            asOrg: data.org || data.isp || data.asname || null,
            network: ipApiNetwork(data),
        };
    }

    /** `ip` vide : ip-api répond pour l'adresse publique de l'appelant. */
    static async fetch(ip: string): Promise<IpApiResponse> {
        const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=${IP_API_FIELDS}`, {
            signal: AbortSignal.timeout(5_000),
        });
        if (res.status === 429) throw new Error("ip-api rate limit reached");
        if (!res.ok) throw new Error(`ip-api responded ${res.status}`);
        return (await res.json()) as IpApiResponse;
    }
}

/**
 * Développement seulement : un clic depuis la machine ou le réseau local (127.0.0.1, 192.168.x)
 * n'a pas d'IP publique. On géolocalise alors l'adresse publique du serveur, qui est celle
 * du visiteur puisqu'il est sur le même réseau. Sans cela, aucun pays n'apparaît en local.
 */
export class LocalNetworkGeoLocator implements IGeoLocator {
    private publicIp: string | null = null;
    private pending: Promise<string | null> | null = null;

    constructor(private readonly inner: IGeoLocator) {}

    private resolvePublicIp(): Promise<string | null> {
        this.pending ??= IpApiGeoLocator.fetch("")
            .then((d) => (this.publicIp = d.query ?? null))
            .catch(() => {
                this.pending = null; // nouvel essai au prochain clic
                return null;
            });
        return this.pending;
    }

    lookupSync(ip: string): GeoData | null {
        if (isPublicIp(ip)) return this.inner.lookupSync(ip);
        if (!this.publicIp) {
            void this.resolvePublicIp();
            return null;
        }
        return this.inner.lookupSync(this.publicIp);
    }

    async lookup(ip: string): Promise<GeoData | null> {
        if (isPublicIp(ip)) return this.inner.lookup(ip);
        const publicIp = this.publicIp ?? (await this.resolvePublicIp());
        return publicIp ? this.inner.lookup(publicIp) : null;
    }
}
