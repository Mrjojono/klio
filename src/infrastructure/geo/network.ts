import type { NetworkType } from "../../domain/entities/ClickEvent";
import type { DetectionRules } from "../../domain/security/rules";

/**
 * Classe le réseau d'après le nom de l'opérateur (ASN). Les bases ASN gratuites ne disent
 * pas si un réseau est un hébergeur : on reconnaît le nom. Les fragments viennent des règles
 * de détection (`networks`) : hébergeurs et scanners de messagerie, puis réseaux mobiles.
 */
export function networkFromOrg(org: string, networks: DetectionRules["networks"]): NetworkType {
    const o = org.toLowerCase();
    if (networks.hosting.some((k) => o.includes(k))) return "hosting";
    if (networks.mobile.some((k) => o.includes(k))) return "mobile";
    return "isp";
}
