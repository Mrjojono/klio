import { domainToUnicode } from "node:url";
import { parse } from "tldts";
import type { Signal } from "./risk";

const SOURCE = "heuristics";

/**
 * Caractères qui ressemblent à des lettres latines (cyrillique, grec, chiffres…).
 * Sous-ensemble volontairement court des « confusables » Unicode, centré sur ce qui
 * sert réellement dans les attaques par homographe.
 */
const CONFUSABLES: Record<string, string> = {
    // Cyrillique
    а: "a", в: "b", с: "c", ԁ: "d", е: "e", ё: "e", һ: "h", н: "h", і: "l", ї: "l", ј: "j",
    к: "k", ӏ: "l", м: "m", о: "o", р: "p", ԛ: "q", ѕ: "s", т: "t", у: "y", х: "x", ԝ: "w",
    ү: "y", ь: "b", п: "n", г: "r",
    // Grec
    α: "a", β: "b", ε: "e", η: "n", ι: "l", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u",
    χ: "x", ω: "w",
    // Latin étendu et chiffres
    ı: "l", ł: "l", ɡ: "g", ø: "o", ß: "ss",
    "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g", "|": "l",
    // `i` et `l` se confondent visuellement : on les fusionne.
    i: "l",
};

/** Forme « squelette » d'un libellé : deux libellés visuellement proches ont le même squelette. */
export function skeleton(label: string): string {
    const base = label
        .normalize("NFKC")
        .toLowerCase()
        .normalize("NFD")
        .replace(/\p{M}/gu, "");
    let out = "";
    for (const ch of base) out += CONFUSABLES[ch] ?? ch;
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
function compareWithBrand(label: string, suffix: string, subdomain: string, brand: ProtectedDomain): Signal | null {
    const target = brand.domain;
    if (label === brand.label && suffix !== brand.suffix) {
        return { source: SOURCE, code: "tld_swap", score: 60, detail: `même nom que ${target}, autre extension` };
    }
    const sk = skeleton(label);
    const brandSk = skeleton(brand.label);
    if (label !== brand.label && sk === brandSk) {
        return { source: SOURCE, code: "homograph", score: 80, detail: `imite visuellement ${target}` };
    }
    const maxDistance = brand.label.length >= 8 ? 2 : 1;
    if (brand.label.length >= 4 && label !== brand.label) {
        const distance = editDistance(sk, brandSk);
        if (distance > 0 && distance <= maxDistance) {
            return { source: SOURCE, code: "typosquat", score: 70, detail: `faute de frappe sur ${target}` };
        }
    }
    const subLabels = subdomain ? subdomain.split(".") : [];
    if (subLabels.some((s) => s === brand.label || skeleton(s) === brandSk)) {
        return { source: SOURCE, code: "brand_in_subdomain", score: 60, detail: `${target} en sous-domaine d'un autre site` };
    }
    if (brand.label.length >= 5 && label !== brand.label && sk.includes(brandSk)) {
        return { source: SOURCE, code: "brand_in_domain", score: 50, detail: `contient le nom de ${target}` };
    }
    return null;
}

/** Indices d'imitation et de domaine suspect pour un nom d'hôte. */
export function analyzeHost(hostname: string, protectedDomains: string[]): Signal[] {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    const parsed = parse(host, { allowPrivateDomains: true });
    if (parsed.isIp) {
        return [{ source: SOURCE, code: "ip_host", score: 30, detail: "adresse IP au lieu d'un nom de domaine" }];
    }

    const signals: Signal[] = [];
    const unicodeHost = domainToUnicode(host) || host;

    for (const label of unicodeHost.split(".")) {
        const scripts = scriptsOf(label);
        if (scripts.size > 1) {
            signals.push({
                source: SOURCE,
                code: "mixed_script",
                score: 60,
                detail: `mélange d'alphabets (${[...scripts].join(", ")}) dans « ${label} »`,
            });
        }
    }

    const registrable = parsed.domain?.toLowerCase();
    const isProtected = registrable != null && protectedDomains.some((d) => registrable === d.toLowerCase());
    if (isProtected) return signals;

    if (unicodeHost !== host && !signals.some((s) => s.code === "mixed_script")) {
        signals.push({ source: SOURCE, code: "idn", score: 15, detail: `nom internationalisé : ${unicodeHost}` });
    }

    if (parsed.domainWithoutSuffix) {
        const label = domainToUnicode(parsed.domainWithoutSuffix) || parsed.domainWithoutSuffix;
        const subdomain = domainToUnicode(parsed.subdomain ?? "") || (parsed.subdomain ?? "");
        for (const domain of protectedDomains) {
            const brand = protectedParts(domain);
            if (!brand) continue;
            const signal = compareWithBrand(label, parsed.publicSuffix ?? "", subdomain, brand);
            if (signal) signals.push(signal);
        }
    }

    if ((parsed.subdomain ?? "").split(".").filter(Boolean).length >= 4) {
        signals.push({ source: SOURCE, code: "many_subdomains", score: 10, detail: "nombre inhabituel de sous-domaines" });
    }
    return signals;
}

const DEFAULT_PORTS = new Set(["", "80", "443"]);

/** Indices portés par l'URL elle-même (en plus de l'hôte). */
export function analyzeUrl(raw: string, protectedDomains: string[]): Signal[] {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return [{ source: SOURCE, code: "invalid_url", score: 30, detail: "URL invalide" }];
    }
    const signals = analyzeHost(url.hostname, protectedDomains);
    if (url.username || url.password) {
        signals.push({
            source: SOURCE,
            code: "credentials_in_url",
            score: 40,
            detail: "« quelquechose@ » avant le domaine : le vrai site est après le @",
        });
    }
    if (url.protocol === "http:") {
        signals.push({ source: SOURCE, code: "no_tls", score: 10, detail: "connexion non chiffrée (http)" });
    }
    if (!DEFAULT_PORTS.has(url.port)) {
        signals.push({ source: SOURCE, code: "unusual_port", score: 10, detail: `port ${url.port}` });
    }
    return signals;
}
