import { domainToUnicode } from "node:url";
import { parse } from "tldts";
import type { Signal } from "./risk";
import type { DetectionRules, HeuristicCode } from "./rules";

const SOURCE = "heuristics";

/** Indice heuristique : son poids vient des règles (ADR-009). */
function signal(rules: DetectionRules, code: HeuristicCode, detail: string): Signal {
    return { source: SOURCE, code, score: rules.scores[code], detail };
}

/** Forme « squelette » d'un libellé : deux libellés visuellement proches ont le même squelette. */
export function skeleton(label: string, confusables: Record<string, string>): string {
    const base = label
        .normalize("NFKC")
        .toLowerCase()
        .normalize("NFD")
        .replace(/\p{M}/gu, "");
    let out = "";
    for (const ch of base) out += confusables[ch] ?? ch;
    return out.replace(/rn/g, "m").replace(/vv/g, "w");
}

/** Distance de Damerau-Levenshtein (alignement optimal) : inversions comptées comme 1. */
export function editDistance(a: string, b: string): number {
    const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
        Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
    );
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
            }
        }
    }
    return d[a.length]![b.length]!;
}

const SCRIPTS: [string, RegExp][] = [
    ["latin", /\p{Script=Latin}/u],
    ["cyrillic", /\p{Script=Cyrillic}/u],
    ["greek", /\p{Script=Greek}/u],
    ["armenian", /\p{Script=Armenian}/u],
    ["cherokee", /\p{Script=Cherokee}/u],
];

function scriptsOf(label: string): Set<string> {
    const found = new Set<string>();
    for (const ch of label) {
        if (!/\p{L}/u.test(ch)) continue;
        const script = SCRIPTS.find(([, re]) => re.test(ch));
        found.add(script ? script[0] : "other");
    }
    return found;
}

type ProtectedDomain = { domain: string; label: string; suffix: string };

function protectedParts(domain: string): ProtectedDomain | null {
    const p = parse(domain, { allowPrivateDomains: true });
    if (!p.domain || !p.domainWithoutSuffix) return null;
    return { domain: p.domain, label: p.domainWithoutSuffix, suffix: p.publicSuffix ?? "" };
}

/** Le libellé imite-t-il la marque ? Renvoie le signal le plus fort, ou null. */
function compareWithBrand(label: string, suffix: string, subdomain: string, brand: ProtectedDomain, rules: DetectionRules): Signal | null {
    const target = brand.domain;
    const { limits, confusables } = rules;
    if (label === brand.label && suffix !== brand.suffix) {
        return signal(rules, "tld_swap", `same name as ${target}, different extension`);
    }
    const sk = skeleton(label, confusables);
    const brandSk = skeleton(brand.label, confusables);
    if (label !== brand.label && sk === brandSk) {
        return signal(rules, "homograph", `imite visuellement ${target}`);
    }
    const maxDistance = brand.label.length >= limits.typosquatTwoEditsLength ? 2 : 1;
    if (brand.label.length >= limits.typosquatMinLength && label !== brand.label) {
        const distance = editDistance(sk, brandSk);
        if (distance > 0 && distance <= maxDistance) {
            return signal(rules, "typosquat", `typo of ${target}`);
        }
    }
    const subLabels = subdomain ? subdomain.split(".") : [];
    if (subLabels.some((s) => s === brand.label || skeleton(s, confusables) === brandSk)) {
        return signal(rules, "brand_in_subdomain", `${target} used as a subdomain of another site`);
    }
    if (brand.label.length >= limits.brandInDomainMinLength && label !== brand.label && sk.includes(brandSk)) {
        return signal(rules, "brand_in_domain", `contains the name ${target}`);
    }
    return null;
}

/** Une marque connue citée dans l'hôte d'un autre site, plus les indices qui l'accompagnent. */
function knownBrandSignals(host: string, registrable: string | undefined, suffix: string, skip: Set<string>, rules: DetectionRules): Signal[] {
    const words = host.split(/[.-]/).filter(Boolean);
    const signals: Signal[] = [];
    for (const [word, official] of Object.entries(rules.brands)) {
        if (!words.includes(word) || official.some((d) => skip.has(d))) continue;
        if (registrable && official.includes(registrable)) continue;
        signals.push(signal(rules, "brand_impersonation", `mentions ${official[0]} on another site`));
        break;
    }
    const found = new Set(words.filter((w) => rules.phishingWords.includes(w)));
    if (found.size >= rules.limits.phishingWordsMin) {
        signals.push(signal(rules, "phishing_words", `phishing words in the address: ${[...found].join(", ")}`));
    }
    if (rules.riskySuffixes.includes(suffix)) {
        signals.push(signal(rules, "risky_tld", `.${suffix}, an extension often used for throwaway sites`));
    }
    return signals;
}

/**
 * Indices d'imitation et de domaine suspect pour un nom d'hôte. `knownBrands` : ajoute les
 * marques des règles (désactivé quand l'appelant les a déjà évaluées).
 */
export function analyzeHost(
    hostname: string,
    protectedDomains: string[],
    rules: DetectionRules,
    options: { knownBrands?: boolean } = {},
): Signal[] {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    const parsed = parse(host, { allowPrivateDomains: true });
    if (parsed.isIp) {
        return [signal(rules, "ip_host", "IP address instead of a domain name")];
    }

    const signals: Signal[] = [];
    const unicodeHost = domainToUnicode(host) || host;

    for (const label of unicodeHost.split(".")) {
        const scripts = scriptsOf(label);
        if (scripts.size > 1) {
            signals.push(signal(rules, "mixed_script", `mixed scripts (${[...scripts].join(", ")}) in "${label}"`));
        }
    }

    const registrable = parsed.domain?.toLowerCase();
    const isProtected = registrable != null && protectedDomains.some((d) => registrable === d.toLowerCase());
    if (isProtected) return signals;

    if (unicodeHost !== host && !signals.some((s) => s.code === "mixed_script")) {
        signals.push(signal(rules, "idn", `internationalized name: ${unicodeHost}`));
    }

    if (parsed.domainWithoutSuffix) {
        const label = domainToUnicode(parsed.domainWithoutSuffix) || parsed.domainWithoutSuffix;
        const subdomain = domainToUnicode(parsed.subdomain ?? "") || (parsed.subdomain ?? "");
        for (const domain of protectedDomains) {
            const brand = protectedParts(domain);
            if (!brand) continue;
            const found = compareWithBrand(label, parsed.publicSuffix ?? "", subdomain, brand, rules);
            if (found) signals.push(found);
        }
    }

    if (options.knownBrands !== false) {
        const skip = new Set(protectedDomains.map((d) => d.toLowerCase()));
        signals.push(...knownBrandSignals(host, registrable, (parsed.publicSuffix ?? "").toLowerCase(), skip, rules));
    }

    if ((parsed.subdomain ?? "").split(".").filter(Boolean).length >= rules.limits.manySubdomains) {
        signals.push(signal(rules, "many_subdomains", "nombre inhabituel de sous-domaines"));
    }
    return signals;
}

const DEFAULT_PORTS = new Set(["", "80", "443"]);

/** Indices portés par l'URL elle-même (en plus de l'hôte). */
export function analyzeUrl(raw: string, protectedDomains: string[], rules: DetectionRules): Signal[] {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return [signal(rules, "invalid_url", "invalid URL")];
    }
    const signals = analyzeHost(url.hostname, protectedDomains, rules);
    if (url.username || url.password) {
        signals.push(signal(rules, "credentials_in_url", "\"something@\" before the domain: the real site is after the @"));
    }
    if (url.protocol === "http:") {
        signals.push(signal(rules, "no_tls", "unencrypted connection (http)"));
    }
    if (!DEFAULT_PORTS.has(url.port)) {
        signals.push(signal(rules, "unusual_port", `port ${url.port}`));
    }
    return signals;
}
