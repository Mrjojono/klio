import { createHash } from "node:crypto";
import { parse } from "tldts";

/** URL sans fragment, hôte en minuscules, port par défaut retiré (forme WHATWG). */
export function canonicalUrl(raw: string): string {
    const url = new URL(raw);
    url.hash = "";
    return url.href;
}

export function urlHash(raw: string): string {
    return createHash("sha256").update(canonicalUrl(raw)).digest("hex");
}

/**
 * Clé de comparaison avec les flux de menaces : hôte (sans `www.`) + chemin, sans schéma
 * ni requête. Les kits de phishing varient souvent les paramètres, pas le chemin.
 */
export function feedKey(raw: string): string | null {
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    let path = url.pathname;
    if (path.length > 1) path = path.replace(/\/+$/, "");
    return `${host}${path === "/" ? "" : path}`;
}

/** Domaine enregistrable (`login.entreprise.co.uk` → `entreprise.co.uk`), ou l'hôte si inconnu. */
export function registrableDomain(host: string): string {
    const parsed = parse(host, { allowPrivateDomains: true });
    return (parsed.domain ?? host).toLowerCase();
}

/**
 * Domaine enregistré auprès d'un registre (suffixes ICANN seulement) : pour
 * `x.pages.dev`, c'est `pages.dev`. Sert à interroger RDAP.
 */
export function icannDomain(host: string): string | null {
    return parse(host, { allowPrivateDomains: false }).domain?.toLowerCase() ?? null;
}

/** `host` est `domain` ou l'un de ses sous-domaines. */
export function hostMatches(host: string, domain: string): boolean {
    const h = host.toLowerCase().replace(/\.$/, "");
    const d = domain.toLowerCase().replace(/^\*\./, "");
    return h === d || h.endsWith(`.${d}`);
}

export function hostOfUrl(raw: string): string | null {
    try {
        return new URL(raw).hostname.toLowerCase();
    } catch {
        return null;
    }
}
