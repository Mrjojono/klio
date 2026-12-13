import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { IRedirectResolver, RedirectChain } from "../../domain/services";
import { isPrivateIp } from "../security/WebhookUrlPolicy";

const BROWSER_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const MAX_HTML_BYTES = 64 * 1024;

export type HostResolver = (host: string) => Promise<string[]>;

const dnsResolver: HostResolver = async (host) =>
    (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Cible d'un `<meta http-equiv="refresh" content="0; url=…">`. */
export function metaRefreshTarget(html: string): string | null {
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
        if (!/http-equiv\s*=\s*["']?refresh/i.test(tag)) continue;
        const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
        const value = content?.[1] ?? content?.[2] ?? "";
        const url = /url\s*=\s*['"]?([^'"\s>]+)/i.exec(value)?.[1];
        if (url) return url.replace(/&amp;/g, "&");
    }
    return null;
}

async function readHead(res: Response, limit: number): Promise<string> {
    if (!res.body) return "";
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (size < limit) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            size += value.byteLength;
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks).toString("utf8", 0, Math.min(size, limit));
}

/**
 * Suit les redirections HTTP (3xx) et `meta refresh`, une étape à la fois, sans jamais
 * entrer dans le réseau interne (protection SSRF à chaque étape).
 */
export class HttpRedirectResolver implements IRedirectResolver {
    constructor(
        private readonly allowPrivate = false,
        private readonly resolveHost: HostResolver = dnsResolver,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async resolve(start: string, options: { maxHops: number; timeoutMs: number }): Promise<RedirectChain> {
        const signal = AbortSignal.timeout(options.timeoutMs);
        const hops: RedirectChain["hops"] = [];
        let current = start;

        for (let step = 0; step <= options.maxHops; step++) {
            let url: URL;
            try {
                url = new URL(current);
            } catch {
                return { hops, finalUrl: current, internal: false, error: "invalid redirect target" };
            }
            if (url.protocol !== "http:" && url.protocol !== "https:") {
                hops.push({ url: current, status: null });
                return { hops, finalUrl: current, internal: false, error: `stops at ${url.protocol} URL` };
            }
            if (!this.allowPrivate && (await this.isInternal(url.hostname))) {
                hops.push({ url: current, status: null });
                return { hops, finalUrl: current, internal: true, error: null };
            }

            let res: Response;
            try {
                res = await this.fetchImpl(current, {
                    method: "GET",
                    redirect: "manual",
                    signal,
                    headers: { "user-agent": BROWSER_UA, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" },
                });
            } catch (err) {
                hops.push({ url: current, status: null });
                const message = err instanceof Error ? err.message : String(err);
                if (signal.aborted) throw new Error(`redirect resolution timed out at ${current}`);
                return { hops, finalUrl: current, internal: false, error: message };
            }
            hops.push({ url: current, status: res.status });

            const location = res.headers.get("location");
            if (res.status >= 300 && res.status < 400 && location) {
                await res.body?.cancel().catch(() => {});
                current = new URL(location, current).href;
                continue;
            }

            const type = res.headers.get("content-type") ?? "";
            if (res.status === 200 && type.includes("html")) {
                const refresh = metaRefreshTarget(await readHead(res, MAX_HTML_BYTES));
                if (refresh) {
                    current = new URL(refresh, current).href;
                    continue;
                }
            } else {
                await res.body?.cancel().catch(() => {});
            }
            return { hops, finalUrl: current, internal: false, error: null };
        }
        return { hops, finalUrl: current, internal: false, error: `more than ${options.maxHops} redirects` };
    }

    /** L'URL vise-t-elle le réseau interne ? (Faux si les adresses privées sont autorisées.) */
    async isInternalUrl(raw: string): Promise<boolean> {
        if (this.allowPrivate) return false;
        return this.isInternal(new URL(raw).hostname);
    }

    private async isInternal(hostname: string): Promise<boolean> {
        const host = hostname.replace(/^\[|\]$/g, "");
        if (isIP(host)) return isPrivateIp(host);
        const addresses = await this.resolveHost(host);
        return addresses.length === 0 || addresses.some(isPrivateIp);
    }
}
