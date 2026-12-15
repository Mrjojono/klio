import { createHmac, timingSafeEqual } from "node:crypto";
import type { UrlScan } from "../../domain/entities/Security";
import { UrlBlockedError } from "../../domain/errors";
import { hostMatches } from "../../domain/security/urls";
import { reasonsOf, type ClickProtection } from "./ClickProtection";

export type SafeLinkOutcome =
    | { kind: "redirect"; url: string }
    | { kind: "warning"; url: string; scan: UrlScan; ack: string };

/**
 * Liens protégés des e-mails (`/s/<jeton>`) : l'URL d'origine est dans le jeton, signée
 * (HMAC). Rien n'est stocké à la réécriture ; tout se décide au clic.
 */
export class SafeLinks {
    private readonly base: string;

    constructor(
        private readonly key: Buffer,
        publicBaseUrl: string,
        private readonly protection: ClickProtection,
        private readonly skipDomains: string[],
    ) {
        this.base = publicBaseUrl.replace(/\/$/, "");
    }

    /** Domaines dont les liens ne sont pas réécrits (internes, de confiance). */
    shouldWrap(raw: string): boolean {
        let url: URL;
        try {
            url = new URL(raw);
        } catch {
            return false;
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") return false;
        if (url.origin === new URL(this.base).origin) return false;
        return !this.skipDomains.some((d) => hostMatches(url.hostname, d));
    }

    wrap(url: string): string {
        const payload = Buffer.from(url, "utf8").toString("base64url");
        return `${this.base}/s/${payload}.${this.sign(payload)}`;
    }

    unwrap(token: string): string | null {
        const dot = token.lastIndexOf(".");
        if (dot <= 0) return null;
        const payload = token.slice(0, dot);
        const given = Buffer.from(token.slice(dot + 1));
        const expected = Buffer.from(this.sign(payload));
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
        const url = Buffer.from(payload, "base64url").toString("utf8");
        return /^https?:\/\//i.test(url) ? url : null;
    }

    /** Retrouve l'URL d'origine si `raw` est un lien protégé Klio. */
    unwrapUrl(raw: string): string | null {
        const prefix = `${this.base}/s/`;
        return raw.startsWith(prefix) ? this.unwrap(raw.slice(prefix.length).split(/[?#]/)[0]!) : null;
    }

    async open(
        url: string,
        ctx: { ipHash: string | null; userAgent: string | null; ack?: string },
        now = new Date(),
    ): Promise<SafeLinkOutcome> {
        const scan = await this.protection.assess(url, "safelink");
        const context = { source: "safelink" as const, linkId: null, workspaceId: null, ...ctx };
        if (!scan || scan.verdict === "ALLOW") return { kind: "redirect", url };

        if (scan.verdict === "BLOCK") {
            await this.protection.record(context, url, "BLOCKED", scan);
            throw new UrlBlockedError(url, scan.score, reasonsOf(scan));
        }

        const scope = `safelink:${url}`;
        if (this.protection.verifyAck(scope, ctx.ack, now)) {
            await this.protection.record(context, url, "BYPASSED", scan);
            return { kind: "redirect", url };
        }
        await this.protection.record(context, url, "WARNED", scan);
        return { kind: "warning", url, scan, ack: this.protection.ackToken(scope, now) };
    }

    private sign(payload: string): string {
        return createHmac("sha256", this.key).update(`safelink|${payload}`).digest("base64url").slice(0, 22);
    }
}
