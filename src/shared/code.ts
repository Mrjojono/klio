import { randomBytes } from "node:crypto";

/** Sans caractères ambigus (0/O, 1/l/I). */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export const ALIAS_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;

/** Chemins utilisés par l'application : un alias ne peut pas les masquer. */
export const RESERVED_CODES = new Set([
    "api",
    "docs",
    "health",
    "dashboard",
    "verify",
    "track",
    "s",
    "p",
    "check",
    "report",
    "static",
    "assets",
    "admin",
    "login",
    "favicon.ico",
    "metrics",
    "robots.txt",
]);

export function isReservedCode(code: string): boolean {
    return RESERVED_CODES.has(code.toLowerCase());
}

/**
 * Code aléatoire uniforme : on rejette les octets au-delà du plus grand multiple
 * de la taille de l'alphabet pour éviter le biais du modulo.
 */
export function randomCode(length = 8, alphabet = CODE_ALPHABET): string {
    const limit = 256 - (256 % alphabet.length);
    let out = "";
    while (out.length < length) {
        for (const byte of randomBytes(length * 2)) {
            if (byte < limit) out += alphabet[byte % alphabet.length];
            if (out.length === length) break;
        }
    }
    return out;
}
