import { hostMatches } from "../domain/security/urls";


/**
 * Raccourcisseurs et redirecteurs publics (liste : règles de détection, `shorteners`). Avec
 * RESOLVE_REDIRECTS=shorteners, seuls ces liens sont suivis à l'avance : suivre n'importe
 * quelle URL consommerait les liens à usage unique (connexion magique, confirmation…).
 */
export function isShortenerHost(host: string, shorteners: string[]): boolean {
    return shorteners.some((d) => hostMatches(host, d));
}
