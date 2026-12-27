import { z } from "zod";
import { HEURISTIC_CODES } from "../../domain/security/rules";

/** Validation des règles de détection (ADR-010), à la lecture en base comme à l'écriture. */

const MAX_ITEMS = 1_000;
const Word = z.string().trim().toLowerCase().regex(/^[a-z0-9]{2,63}$/, "a lowercase word, letters and digits only");
const Domain = z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)*$/, "a domain name, e.g. paypal.com");
const Suffix = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)*$/, "an extension without the leading dot, e.g. xyz");
/** Fragment de nom d'opérateur : sans rognage (« mtn » suivi d'une espace est voulu). */
const OrgFragment = z.string().min(1).max(100).toLowerCase();
const Weight = z.number().int().min(0).max(100);
const Count = z.number().int().min(1).max(10_000);

const Brands = z.record(Word, z.array(Domain).min(1).max(50)).refine((b) => Object.keys(b).length <= MAX_ITEMS, "too many brands");

const allScores = Object.fromEntries(HEURISTIC_CODES.map((c) => [c, Weight])) as Record<(typeof HEURISTIC_CODES)[number], typeof Weight>;

export const PlatformDetectionSchema = z.object({
    brands: Brands,
    phishingWords: z.array(Word).max(MAX_ITEMS),
    riskySuffixes: z.array(Suffix).max(MAX_ITEMS),
    confusables: z.record(z.string().min(1).max(2), z.string().min(1).max(4)),
    shorteners: z.array(Domain).max(MAX_ITEMS),
    networks: z.object({
        hosting: z.array(OrgFragment).max(MAX_ITEMS),
        mobile: z.array(OrgFragment).max(MAX_ITEMS),
    }),
    /** Absent (ancien client) : la liste en place est gardée. */
    passwordWords: z.array(z.string().trim().toLowerCase().regex(/^[a-z]{3,63}$/, "a word of 3 letters or more, without accents or digits")).max(MAX_ITEMS).optional(),
    // Chaque indice doit avoir un poids : un oubli est refusé avec le nom de l'indice.
    scores: z.object(allScores).strict(),
    limits: z
        .object({
            typosquatMinLength: Count,
            typosquatTwoEditsLength: Count,
            brandInDomainMinLength: Count,
            manySubdomains: Count,
            phishingWordsMin: Count,
            longRedirectChainHops: Count,
            veryNewDomainDays: Count,
            newDomainDays: Count,
        })
        .strict(),
});

export const WorkspaceDetectionSchema = z.object({
    brands: Brands.default({}),
    phishingWords: z.array(Word).max(MAX_ITEMS).default([]),
    riskySuffixes: z.array(Suffix).max(MAX_ITEMS).default([]),
    /** Poids propres au workspace : seuls les indices cités changent. */
    scores: z.object(allScores).partial().strict().default({}),
});

/** Message lisible : chaque champ fautif avec son chemin. */
export function describeIssues(error: z.ZodError): string {
    return error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
}
