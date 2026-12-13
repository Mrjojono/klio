import { hostMatches } from "../domain/security/urls";

/**
 * Raccourcisseurs et redirecteurs publics courants. Avec RESOLVE_REDIRECTS=shorteners,
 * seuls ces liens sont suivis à l'avance : suivre n'importe quelle URL consommerait les
 * liens à usage unique (connexion magique, confirmation, désinscription).
 */
export const SHORTENER_DOMAINS = [
    "bit.ly",
    "bitly.com",
    "t.co",
    "tinyurl.com",
    "goo.gl",
    "ow.ly",
    "is.gd",
    "v.gd",
    "buff.ly",
    "rebrand.ly",
    "cutt.ly",
    "shorturl.at",
    "rb.gy",
    "t.ly",
    "tiny.cc",
    "lnkd.in",
    "s.id",
    "shorte.st",
    "adf.ly",
    "bl.ink",
    "short.io",
    "qrco.de",
    "linktr.ee",
    "urlz.fr",
    "x.co",
    "trib.al",
    "dlvr.it",
    "soo.gd",
    "clck.ru",
    "u.to",
];

export function isShortenerHost(host: string): boolean {
    return SHORTENER_DOMAINS.some((d) => hostMatches(host, d));
}
