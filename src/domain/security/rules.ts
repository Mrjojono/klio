/**
 * Données de détection (ADR-009) : listes et poids des heuristiques. Elles ne sont pas
 * codées en dur : elles viennent de `config/detection.json` (ou de DETECTION_RULES_FILE),
 * validé au démarrage, et sont passées aux fonctions de détection.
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
    scores: Record<HeuristicCode, number>;
    limits: DetectionLimits;
};
