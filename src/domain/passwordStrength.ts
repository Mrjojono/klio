export const MIN_PASSWORD_LENGTH = 10;

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i" };
const ALPHABET = "abcdefghijklmnopqrstuvwxyz";

const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const letters = (s: string) => [...s].map((c) => LEET[c] ?? c).join("").replace(/[^a-z]/g, "");

/** « P@ssw0rd2026! » → « password » : ce qu'il reste sans chiffres ajoutés autour ni lettres déguisées. */
function cores(password: string): string[] {
    const p = plain(password);
    const end = p.replace(/[^a-z]+$/, "");
    return [...new Set([letters(p), letters(end), letters(end.replace(/^[^a-z]+/, ""))])].filter(Boolean);
}

/**
 * Mot de passe que devine une attaque par dictionnaire : un ou deux mots courants (répétés ou
 * non) habillés de chiffres et de symboles, une suite, ou presque toujours le même caractère.
 * `words` : liste réglable en base ; `personal` : nom et adresse du compte.
 */
export function isGuessable(password: string, words: Iterable<string>, personal: string[] = []): boolean {
    if (/^\d+$/.test(password) || new Set(password).size < 5) return true;
    const own = personal.flatMap((s) => plain(s).split(/[^a-z]+/)).filter((w) => w.length >= 3);
    const known = new Set([...words, ...own]);
    return cores(password).some((core) => {
        const unit = /^(.+?)\1+$/.exec(core)?.[1] ?? core;
        if (known.has(unit) || (unit.length >= 4 && ALPHABET.includes(unit))) return true;
        for (let i = 1; i < unit.length; i++) if (known.has(unit.slice(0, i)) && known.has(unit.slice(i))) return true;
        return false;
    });
}
