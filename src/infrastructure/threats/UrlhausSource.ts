import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import type { IThreatSource, ThreatMatch } from "../../domain/services";

const API = "https://urlhaus-api.abuse.ch/v1/url/";
const CACHE_TTL_S = 3_600;

type UrlhausAnswer = { query_status: string; url_status?: string; threat?: string; tags?: string[] | null };

/** API URLhaus (abuse.ch) : URL de distribution de logiciels malveillants. Clé gratuite. */
export class UrlhausSource implements IThreatSource {
    readonly name = "urlhaus";

    constructor(
        private readonly authKey: string,
        private readonly redis: Redis,
        /** Poids d'une URL connue d'URLhaus mais hors ligne (règles de détection, `urlhaus_known`). */
        private readonly knownScore: () => number,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async check(urls: string[]): Promise<ThreatMatch[]> {
        const answers = await Promise.all(urls.slice(0, 5).map(async (url) => [url, await this.lookup(url)] as const));
        const matches: ThreatMatch[] = [];
        for (const [url, a] of answers) {
            if (a.query_status !== "ok") continue;
            const threat = a.threat ?? "malware";
            if (a.url_status === "online") {
                matches.push({ source: this.name, code: "urlhaus_online", critical: true, score: 100, detail: `URLhaus : ${threat} (${url})` });
            } else {
                matches.push({ source: this.name, code: "urlhaus_known", critical: false, score: this.knownScore(), detail: `URLhaus : ancien ${threat}` });
            }
        }
        return matches;
    }

    private async lookup(url: string): Promise<UrlhausAnswer> {
        const cacheKey = `klio:urlhaus:${createHash("sha256").update(url).digest("hex")}`;
        const cached = await this.redis.get(cacheKey);
        if (cached) return JSON.parse(cached) as UrlhausAnswer;

        const res = await this.fetchImpl(API, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", "Auth-Key": this.authKey },
            body: new URLSearchParams({ url }).toString(),
            signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) throw new Error(`URLhaus responded ${res.status}`);
        const answer = (await res.json()) as UrlhausAnswer;
        if (answer.query_status !== "ok" && answer.query_status !== "no_results") {
            throw new Error(`URLhaus query_status ${answer.query_status}`);
        }
        const compact = { query_status: answer.query_status, url_status: answer.url_status, threat: answer.threat };
        await this.redis.set(cacheKey, JSON.stringify(compact), "EX", CACHE_TTL_S);
        return compact;
    }
}
