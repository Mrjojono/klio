import { Reader, type AsnResponse, type CityResponse } from "maxmind";
import { cityName, combineGuesses, type GeoGuess, type GeoSource } from "../../domain/geo";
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
    readonly sources: GeoSource[] = [];
    async lookup(): Promise<GeoData | null> {
        return null;
    }
    lookupSync(): GeoData | null {
        return null;
    }
}

type LocalBase = { source: GeoSource; read: (ip: string) => CityResponse | null };

/** Quelle base est dans ce fichier, d'après ses métadonnées. */
export function sourceOf(databaseType: string): GeoSource {
    if (/dbip/i.test(databaseType)) return "dbip";
    return /ip2l/i.test(databaseType) ? "ip2location" : "geolite2";
}

/** Réponse d'une base au format commun, position arrondie. */
export function guessOf(source: GeoSource, res: CityResponse | null): GeoGuess | null {
    if (!res) return null;
    const timezone = res.location?.time_zone;
    return {
        source,
        countryCode: res.country?.iso_code ?? null,
        country: res.country?.names?.en ?? null,
        region: res.subdivisions?.[0]?.names?.en ?? null,
        city: cityName(res.city?.names?.en),
        ...coordinates(res.location?.latitude, res.location?.longitude),
        // Certaines bases donnent un décalage (« +00:00 ») au lieu d'un fuseau.
        timezone: timezone?.includes("/") ? timezone : null,
        radiusKm: res.location?.accuracy_radius ?? null,
    };
}

/**
 * Fichier lu à la demande par le système : plusieurs bases tiennent dans une petite mémoire.
 * `Bun.mmap` demande le droit d'écriture ; sur un fichier protégé, il est chargé en entier.
 */
export async function openMapped<T extends CityResponse | AsnResponse>(path: string): Promise<Reader<T>> {
    let bytes: Uint8Array;
    try {
        bytes = Bun.mmap(path);
    } catch {
        bytes = await Bun.file(path).bytes();
    }
    return new Reader<T>(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

/**
 * Bases MMDB locales (DB-IP Lite, GeoLite2, IP2Location LITE : même format). Aucune IP envoyée à un
 * tiers, réponse en microsecondes, donc utilisable dans la redirection (routage par pays). Avec
 * plusieurs bases, voir `combineGuesses`. La base ASN, facultative, donne le réseau d'origine.
 */
export class LocalGeoLocator implements IGeoLocator {
    readonly sources: GeoSource[];

    constructor(
        private readonly bases: LocalBase[],
        private readonly asn: Pick<Reader<AsnResponse>, "get"> | null,
        /** Fragments d'opérateurs en vigueur (règles de détection, modifiables à chaud). */
        private readonly networks: () => DetectionRules["networks"],
    ) {
        this.sources = bases.map((b) => b.source);
    }

    /** `paths` : par ordre de préférence quand les bases ne s'accordent pas. */
    static async open(paths: string[], asnPath: string | undefined, networks: () => DetectionRules["networks"]): Promise<LocalGeoLocator> {
        const readers = await Promise.all(paths.map((p) => openMapped<CityResponse>(p)));
        const bases = readers.map((r) => ({ source: sourceOf(r.metadata.databaseType), read: (ip: string) => r.get(ip) }));
        return new LocalGeoLocator(bases, asnPath ? await openMapped<AsnResponse>(asnPath) : null, networks);
    }

    lookupSync(ip: string): GeoData | null {
        if (!isPublicIp(ip)) return null;
        const guesses = this.bases.map((b) => guessOf(b.source, b.read(ip))).filter((g) => g !== null);
        const as = this.asn?.get(ip) ?? null;
        if (!guesses.length && !as) return null;
        const asOrg = as?.autonomous_system_organization ?? null;
        const network = asOrg ? networkFromOrg(asOrg, this.networks()) : null;
        const { guesses: geoGuesses, ...place } = combineGuesses(guesses, network);
        return { ...place, geoGuesses, asn: as?.autonomous_system_number ?? null, asOrg, network };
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
    readonly sources: GeoSource[] = ["ipapi"];

    lookupSync(): GeoData | null {
        return null;
    }

    async lookup(ip: string): Promise<GeoData | null> {
        if (!isPublicIp(ip)) return null;
        const data = await IpApiGeoLocator.fetch(ip);
        if (data.status !== "success") return null;
        const asn = data.as ? Number(/^AS(\d+)/.exec(data.as)?.[1]) || null : null;
        const network = ipApiNetwork(data);
        const guess: GeoGuess = {
            source: "ipapi",
            country: data.country ?? null,
            countryCode: data.countryCode ?? null,
            city: cityName(data.city),
            region: data.regionName ?? null,
            ...coordinates(data.lat, data.lon),
            timezone: data.timezone ?? null,
            radiusKm: null,
        };
        const { guesses: geoGuesses, ...place } = combineGuesses([guess], network);
        return { ...place, geoGuesses, asn, asOrg: data.org || data.isp || data.asname || null, network };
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

    get sources() {
        return this.inner.sources;
    }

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
