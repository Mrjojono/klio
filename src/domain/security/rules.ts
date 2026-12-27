/**
 * Règles de détection (ADR-009, ADR-010) : listes et poids des heuristiques. Elles ne sont
 * pas codées en dur : elles sont en base (règles communes posées par la migration, ajouts
 * de chaque workspace), modifiables depuis la console, et passées aux fonctions de détection.
 */

/** Indices heuristiques dont le poids est réglable. */
export const HEURISTIC_CODES = [
    "tld_swap",
    "homograph",
    "typosquat",
    "brand_in_subdomain",
    "brand_in_domain",
    "brand_impersonation",
    "phishing_words",
    "risky_tld",
    "mixed_script",
    "idn",
    "many_subdomains",
    "ip_host",
    "invalid_url",
    "credentials_in_url",
    "no_tls",
    "unusual_port",
    "long_redirect_chain",
    "nested_shortener",
    "redirect_to_internal",
    "very_new_domain",
    "new_domain",
    "urlhaus_known",
] as const;

export type HeuristicCode = (typeof HEURISTIC_CODES)[number];

export type DetectionLimits = {
    /** Longueur minimale d'une marque pour chercher des fautes de frappe. */
    typosquatMinLength: number;
    /** À partir de cette longueur, deux fautes de frappe comptent encore. */
    typosquatTwoEditsLength: number;
    /** Longueur minimale d'une marque pour la chercher à l'intérieur d'un nom. */
    brandInDomainMinLength: number;
    /** Nombre de sous-domaines jugé inhabituel. */
    manySubdomains: number;
    /** Nombre de mots d'hameçonnage distincts qui forment un indice. */
    phishingWordsMin: number;
    /** Au-delà de ce nombre de sauts, la chaîne de redirections est suspecte. */
    longRedirectChainHops: number;
    veryNewDomainDays: number;
    newDomainDays: number;
};

export type DetectionRules = {
    /** Mot cherché dans l'hôte → domaines officiels de la marque. */
    brands: Record<string, string[]>;
    phishingWords: string[];
    /** Extensions (suffixes publics) souvent utilisées pour des sites jetables. */
    riskySuffixes: string[];
    /** Caractère trompeur → lettre latine qu'il imite. */
    confusables: Record<string, string>;
    /** Raccourcisseurs et redirecteurs publics. */
    shorteners: string[];
    /** Fragments de noms d'opérateurs (ASN) : hébergeurs et réseaux mobiles. */
    networks: { hosting: string[]; mobile: string[] };
    /** Mots refusés comme base d'un mot de passe de compte. */
    passwordWords: string[];
    scores: Record<HeuristicCode, number>;
    limits: DetectionLimits;
};

/**
 * Ajouts propres à un workspace : ils s'ajoutent aux règles communes sans les modifier.
 * `scores` remplace le poids d'un indice pour ce workspace seulement.
 */
export type WorkspaceDetection = {
    brands: Record<string, string[]>;
    phishingWords: string[];
    riskySuffixes: string[];
    scores: Partial<Record<HeuristicCode, number>>;
};

export const EMPTY_WORKSPACE_DETECTION: WorkspaceDetection = { brands: {}, phishingWords: [], riskySuffixes: [], scores: {} };

export function hasWorkspaceDetection(ws: WorkspaceDetection): boolean {
    return (
        Object.keys(ws.brands).length > 0 || ws.phishingWords.length > 0 || ws.riskySuffixes.length > 0 || Object.keys(ws.scores).length > 0
    );
}

/** Règles effectives d'un workspace : communes + ajouts, poids du workspace prioritaires. */
export function mergeDetection(platform: DetectionRules, ws: WorkspaceDetection): DetectionRules {
    if (!hasWorkspaceDetection(ws)) return platform;
    const brands: Record<string, string[]> = { ...platform.brands };
    for (const [word, domains] of Object.entries(ws.brands)) {
        brands[word] = [...new Set([...(brands[word] ?? []), ...domains])];
    }
    return {
        ...platform,
        brands,
        phishingWords: [...new Set([...platform.phishingWords, ...ws.phishingWords])],
        riskySuffixes: [...new Set([...platform.riskySuffixes, ...ws.riskySuffixes])],
        scores: { ...platform.scores, ...ws.scores },
    };
}
