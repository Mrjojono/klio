import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { IIpPrivacy } from "../../domain/services";

/** `::ffff:1.2.3.4` → `1.2.3.4`, et supprime l'éventuel identifiant de zone IPv6. */
export function normalizeIp(raw: string): string {
    const ip = raw.trim().split("%")[0]!;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    return mapped ? mapped[1]! : ip.toLowerCase();
}

export function ipv4ToInt(ip: string): number {
    return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

/** Développe une IPv6 (y compris `::` et suffixe IPv4) en entier 128 bits. */
export function ipv6ToBigInt(ip: string): bigint {
    let address = ip;
    const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(address);
    if (v4) {
        const n = ipv4ToInt(v4[1]!);
        address = address.replace(v4[1]!, `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`);
    }
    const [head, tail] = address.split("::");
    const headParts = head ? head.split(":") : [];
    const tailParts = tail ? tail.split(":") : [];
    const missing = 8 - headParts.length - tailParts.length;
    const parts = address.includes("::")
        ? [...headParts, ...Array(missing).fill("0"), ...tailParts]
        : headParts;
    return parts.reduce((acc, part) => (acc << 16n) + BigInt(parseInt(part || "0", 16)), 0n);
}

/** IPv4 : dernier octet à zéro. IPv6 : on garde le /48. */
export function anonymizeIp(raw: string): string {
    const ip = normalizeIp(raw);
    const version = isIP(ip);
    if (version === 4) return ip.replace(/\.\d+$/, ".0");
    if (version === 6) {
        const n = ipv6ToBigInt(ip) & (((1n << 48n) - 1n) << 80n);
        const groups = Array.from({ length: 3 }, (_, i) => ((n >> BigInt(112 - i * 16)) & 0xffffn).toString(16));
        return `${groups.join(":")}::`;
    }
    return "unknown";
}

export class IpPrivacy implements IIpPrivacy {
    constructor(
        private readonly secret: string,
        private readonly storage: "full" | "anonymized" | "none",
    ) {}

    hash(ip: string): string {
        return createHmac("sha256", this.secret).update(normalizeIp(ip)).digest("hex");
    }

    toStored(ip: string): string | null {
        if (this.storage === "none") return null;
        return this.storage === "full" ? normalizeIp(ip) : anonymizeIp(ip);
    }
}
