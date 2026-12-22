/** Domaine personnalisé d'un workspace (ADR-008). */
export type CustomDomain = {
    id: string;
    workspaceId: string;
    hostname: string;
    verificationToken: string;
    verifiedAt: Date | null;
    lastCheckedAt: Date | null;
    lastError: string | null;
    rootRedirectUrl: string | null;
    hostingStatus: string | null;
    hostingError: string | null;
    createdAt: Date;
};

/** Nom de l'enregistrement TXT qui prouve la propriété. */
export const verificationRecordName = (hostname: string) => `_klio.${hostname}`;
export const verificationRecordValue = (token: string) => `klio-verify=${token}`;

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * Nom d'hôte saisi → forme canonique (minuscules, sans schéma, chemin, port ni point
 * final), ou null s'il n'est pas un nom de domaine public plausible.
 */
export function normalizeHostname(raw: string): string | null {
    let h = raw.trim().toLowerCase();
    h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
    try {
        // Noms internationalisés : forme punycode.
        h = new URL(`http://${h}`).hostname;
    } catch {
        return null;
    }
    if (h.length > 253 || /^\d+(\.\d+){3}$/.test(h) || h.includes(":")) return null;
    const labels = h.split(".");
    if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
    if (/^\d+$/.test(labels.at(-1)!)) return null;
    if (["localhost", "local", "internal", "test", "example", "invalid"].includes(labels.at(-1)!)) return null;
    return h;
}
