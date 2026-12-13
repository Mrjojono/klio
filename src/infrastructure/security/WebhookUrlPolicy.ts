import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { BusinessRuleError } from "../../domain/errors";
import type { IWebhookUrlPolicy } from "../../domain/services";
import { ipv4ToInt, ipv6ToBigInt, normalizeIp } from "./ip";

const V4_BLOCKED: [string, number][] = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
];

const V6_BLOCKED: [string, number][] = [
    ["::", 128],
    ["::1", 128],
    ["64:ff9b::", 96],
    ["fc00::", 7],
    ["fe80::", 10],
    ["ff00::", 8],
];

export function isPrivateIp(raw: string): boolean {
    const ip = normalizeIp(raw);
    const version = isIP(ip);
    if (version === 4) {
        const n = ipv4ToInt(ip);
        return V4_BLOCKED.some(([base, bits]) => {
            const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
            return (n & mask) === (ipv4ToInt(base) & mask);
        });
    }
    if (version === 6) {
        const n = ipv6ToBigInt(ip);
        return V6_BLOCKED.some(([base, bits]) => {
            const mask = ((1n << BigInt(bits)) - 1n) << BigInt(128 - bits);
            return (n & mask) === (ipv6ToBigInt(base) & mask);
        });
    }
    return true;
}

/**
 * Protection SSRF : un webhook ne doit pas pouvoir viser le réseau interne
 * (base de données, métadonnées cloud 169.254.169.254, localhost…).
 * Vérifié à la configuration ET à chaque envoi (le DNS peut changer).
 */
export class WebhookUrlPolicy implements IWebhookUrlPolicy {
    constructor(
        private readonly allowPrivate: boolean,
        private readonly resolve: (host: string) => Promise<string[]> = async (host) =>
            (await lookup(host, { all: true, verbatim: true })).map((a) => a.address),
    ) {}

    async assertAllowed(rawUrl: string): Promise<void> {
        let url: URL;
        try {
            url = new URL(rawUrl);
        } catch {
            throw new BusinessRuleError("INVALID_WEBHOOK_URL", "Invalid webhook URL");
        }
        if (url.protocol !== "https:" && url.protocol !== "http:") {
            throw new BusinessRuleError("INVALID_WEBHOOK_URL", "Webhook URL must use http(s)");
        }
        if (url.username || url.password) {
            throw new BusinessRuleError("INVALID_WEBHOOK_URL", "Credentials in webhook URL are not allowed");
        }
        if (this.allowPrivate) return;

        const host = url.hostname.replace(/^\[|\]$/g, "");
        let addresses: string[];
        try {
            addresses = isIP(host) ? [host] : await this.resolve(host);
        } catch {
            throw new BusinessRuleError("INVALID_WEBHOOK_URL", `Cannot resolve ${host}`);
        }
        if (addresses.length === 0 || addresses.some(isPrivateIp)) {
            throw new BusinessRuleError(
                "PRIVATE_WEBHOOK_URL",
                "Webhook URL resolves to a private or reserved address",
            );
        }
    }
}
