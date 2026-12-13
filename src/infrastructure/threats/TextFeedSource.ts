import type { Redis } from "ioredis";
import { feedKey } from "../../domain/security/urls";
import type { ISyncableThreatSource, Logger, ThreatMatch } from "../../domain/services";

const MAX_FEED_BYTES = 100 * 1024 * 1024;
const CHUNK = 10_000;

/**
 * Flux texte (une URL par ligne, `#` = commentaire) : OpenPhish, export URLhaus, liste maison.
 * Téléchargé périodiquement dans un ensemble Redis ; la vérification est locale et instantanée.
 */
export class TextFeedSource implements ISyncableThreatSource {
    readonly name: string;
    private readonly key: string;

    constructor(
        name: string,
        private readonly url: string,
        private readonly redis: Redis,
        private readonly logger: Logger,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {
        this.name = `feed:${name}`;
        this.key = `klio:feed:${name}`;
    }

    async sync(): Promise<{ entries: number }> {
        const res = await this.fetchImpl(this.url, {
            headers: { "user-agent": "Klio-ThreatFeeds/1.0" },
            signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) throw new Error(`${this.name}: HTTP ${res.status}`);
        const length = Number(res.headers.get("content-length") ?? 0);
        if (length > MAX_FEED_BYTES) throw new Error(`${this.name}: feed too large (${length} bytes)`);
        const text = await res.text();

        const keys = new Set<string>();
        for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            const key = feedKey(trimmed);
            if (key) keys.add(key);
        }
        // Un flux vide est plus probablement une panne qu'une absence de menace : on garde l'ancien.
        if (keys.size === 0) throw new Error(`${this.name}: empty feed, keeping previous data`);

        const tmp = `${this.key}:tmp`;
        await this.redis.del(tmp);
        const all = [...keys];
        for (let i = 0; i < all.length; i += CHUNK) await this.redis.sadd(tmp, ...all.slice(i, i + CHUNK));
        await this.redis
            .multi()
            .rename(tmp, this.key)
            .set(`${this.key}:meta`, JSON.stringify({ entries: keys.size, syncedAt: new Date().toISOString() }))
            .exec();
        this.logger.info({ feed: this.name, entries: keys.size }, "threat feed synced");
        return { entries: keys.size };
    }

    async check(urls: string[]): Promise<ThreatMatch[]> {
        const keys = [...new Set(urls.map(feedKey).filter((k): k is string => Boolean(k)))];
        if (keys.length === 0) return [];
        if (!(await this.redis.exists(this.key))) throw new Error(`${this.name}: not synced yet`);
        const hits = await this.redis.smismember(this.key, ...keys);
        return keys
            .filter((_, i) => hits[i] === 1)
            .map((key) => ({
                source: this.name,
                code: "listed_in_feed",
                critical: true,
                score: 100,
                detail: `${key} is listed in ${this.name.slice(5)}`,
            }));
    }
}
