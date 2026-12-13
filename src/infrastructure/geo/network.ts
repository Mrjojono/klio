import type { NetworkType } from "../../domain/entities/ClickEvent";

/**
 * Organisations d'hébergement et de sécurité de messagerie dont les clics sont presque toujours
 * automatiques (scanners Safe Links / Proofpoint / Mimecast, aperçus, crawlers).
 * Les bases ASN gratuites ne disent pas si un réseau est un hébergeur : on reconnaît le nom.
 * Exclus volontairement : les proxys qui relaient de vrais employés (Zscaler, Cisco Umbrella,
 * Cloudflare WARP, Palo Alto Prisma…), sinon leurs clics humains passeraient pour des robots.
 */
const HOSTING_ORGS = [
    "amazon",
    "aws",
    "google cloud",
    "google llc",
    "microsoft",
    "azure",
    "digitalocean",
    "ovh",
    "hetzner",
    "linode",
    "akamai",
    "oracle",
    "alibaba",
    "tencent",
    "scaleway",
    "online s.a.s",
    "vultr",
    "choopa",
    "contabo",
    "leaseweb",
    "m247",
    "datacamp",
    "hostinger",
    "ionos",
    "fastly",
    "proofpoint",
    "mimecast",
    "barracuda",
    "trend micro",
];

const MOBILE_ORGS = ["mobile", "wireless", "cellular", "mtn ", "safaricom", "airtel"];

export function networkFromOrg(org: string): NetworkType {
    const o = org.toLowerCase();
    if (HOSTING_ORGS.some((k) => o.includes(k))) return "hosting";
    if (MOBILE_ORGS.some((k) => o.includes(k))) return "mobile";
    return "isp";
}
