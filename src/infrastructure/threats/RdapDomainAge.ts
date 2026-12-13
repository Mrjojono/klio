import type { Redis } from "ioredis";
import type { IDomainAgeLookup } from "../../domain/services";

const FOUND_TTL_S = 7 * 86_400;
const MISSING_TTL_S = 86_400;

/**
 * Âge du domaine via RDAP (successeur de WHOIS, JSON, sans clé). rdap.org redirige vers
 * le serveur du registre. Résultat mis en cache : la date de création ne change pas.
 */
export class RdapDomainAge implements IDomainAgeLookup {
    constructor(
        private readonly baseUrl: string,
        private readonly redis: Redis,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async registeredAt(domain: string): Promise<Date | null> {
        const cacheKey = `klio:rdap:${domain}`;
        const cached = await this.redis.get(cacheKey);
        if (cached) return cached === "none" ? null : new Date(cached);

        const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/domain/${encodeURIComponent(domain)}`, {
            headers: { accept: "application/rdap+json, application/json" },
            signal: AbortSignal.timeout(4_000),
        });
        if (res.status === 404) {
            await this.redis.set(cacheKey, "none", "EX", MISSING_TTL_S);
            return null;
        }
        if (!res.ok) throw new Error(`RDAP responded ${res.status} for ${domain}`);
        const data = (await res.json()) as { events?: { eventAction?: string; eventDate?: string }[] };
        const raw = data.events?.find((e) => e.eventAction === "registration")?.eventDate;
        const date = raw ? new Date(raw) : null;
        const valid = date && !Number.isNaN(date.getTime()) ? date : null;
        await this.redis.set(cacheKey, valid ? valid.toISOString() : "none", "EX", valid ? FOUND_TTL_S : MISSING_TTL_S);
        return valid;
    }
}
