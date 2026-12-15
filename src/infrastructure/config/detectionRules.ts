import { readFileSync } from "node:fs";
import { z } from "zod";
import { HEURISTIC_CODES, type DetectionRules } from "../../domain/security/rules";

/** Les clés `$comment` documentent le fichier : on les retire avant validation. */
function withoutComments(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutComments);
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value)
                .filter(([k]) => !k.startsWith("$"))
                .map(([k, v]) => [k, withoutComments(v)]),
        );
    }
    return value;
}

const lower = z.string().trim().min(1).transform((s) => s.toLowerCase());
const Word = z.string().regex(/^[a-z0-9]+$/, "a lowercase word without dot or dash");
const Count = z.number().int().min(1).max(10_000);

const RulesSchema = z.object({
    brands: z.record(Word, z.array(lower).min(1)),
    phishingWords: z.array(Word),
    riskySuffixes: z.array(lower.transform((s) => s.replace(/^\./, ""))),
    confusables: z.record(z.string().min(1).max(2), z.string().min(1).max(4)),
    shorteners: z.array(lower),
    // Les fragments peuvent finir par une espace (« mtn ») : on ne les rogne pas.
    networks: z.object({
        hosting: z.array(z.string().min(1).transform((s) => s.toLowerCase())),
        mobile: z.array(z.string().min(1).transform((s) => s.toLowerCase())),
    }),
    // Chaque indice doit avoir un poids : un oubli dans le fichier est une erreur au démarrage.
    scores: z.object(Object.fromEntries(HEURISTIC_CODES.map((c) => [c, z.number().int().min(0).max(100)])) as Record<
        (typeof HEURISTIC_CODES)[number],
        z.ZodNumber
    >),
    limits: z.object({
        typosquatMinLength: Count,
        typosquatTwoEditsLength: Count,
        brandInDomainMinLength: Count,
        manySubdomains: Count,
        phishingWordsMin: Count,
        longRedirectChainHops: Count,
        veryNewDomainDays: Count,
        newDomainDays: Count,
    }),
});

/** Fichier livré avec Klio (relatif au dossier de lancement, la racine du projet). */
export const DEFAULT_DETECTION_RULES_FILE = "config/detection.json";

export function parseDetectionRules(raw: unknown, origin = "detection rules"): DetectionRules {
    const result = RulesSchema.safeParse(withoutComments(raw));
    if (!result.success) {
        const issues = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
        throw new Error(`Invalid ${origin}:\n${issues}`);
    }
    return result.data as DetectionRules;
}

/** Lit et valide le fichier de règles. Une erreur arrête le démarrage, avec le champ fautif. */
export function loadDetectionRules(path = DEFAULT_DETECTION_RULES_FILE): DetectionRules {
    let raw: unknown;
    try {
        raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
        throw new Error(`Cannot read detection rules from ${path}: ${(err as Error).message}`);
    }
    return parseDetectionRules(raw, `detection rules (${path})`);
}
