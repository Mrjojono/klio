import { z } from "zod";

const DEV_IP_HASH_SECRET = "dev-only-ip-hash-secret-change-me";

const bool = z
    .enum(["true", "false", "1", "0"])
    .transform((v) => v === "true" || v === "1");

/** Liste séparée par des virgules, en minuscules, sans vides. */
const csv = z
    .string()
    .transform((v) =>
        v
            .split(",")
            .map((x) => x.trim().toLowerCase())
            .filter(Boolean),
    );

const hex = (bytes: number) =>
    z.string().regex(new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`));

export const ANCHOR_CHAINS = [
    "hardhat",
    "sepolia",
    "base",
    "baseSepolia",
    "optimism",
    "optimismSepolia",
    "arbitrum",
    "arbitrumSepolia",
    "polygon",
    "polygonAmoy",
] as const;

const EnvSchema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    HOST: z.string().default("::"),
    PUBLIC_BASE_URL: z.url().default("http://127.0.0.1:3000"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().optional(),
    REDIS_HOST: z.string().default("127.0.0.1"),
    REDIS_PORT: z.coerce.number().int().positive().default(6379),

    /** "true", "false", un nombre de proxys, ou une liste d'IP/CIDR séparées par des virgules. */
    TRUST_PROXY: z.string().default("false"),
    /**
     * En-tête posé par le proxy de bord qui porte l'IP du client, par ex. `cf-connecting-ip`
     * (Cloudflare devant Render). Il prime sur X-Forwarded-For. À ne régler que si le service
     * n'est joignable qu'à travers ce proxy : sinon un client pourrait choisir son IP.
     */
    CLIENT_IP_HEADER: z
        .string()
        .regex(/^[A-Za-z0-9-]+$/, "a single header name, e.g. cf-connecting-ip")
        .transform((h) => h.toLowerCase())
        .optional(),
    /**
     * Clé du super-admin (ADR-005), optionnelle. Sans elle et sans aucun compte,
     * l'API de gestion reste ouverte (mode ouvert, workspace par défaut).
     */
    ADMIN_API_KEY: z.string().min(16).optional(),
    /** Inscription libre : chaque inscrit reçoit son propre workspace. Sinon, sur invitation. */
    ALLOW_SIGNUP: bool.default(false),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
    /** Requêtes /api par minute et par workspace (0 : sans quota). Le super-admin n'est pas compté. */
    WORKSPACE_RATE_LIMIT: z.coerce.number().int().min(0).default(600),
    /** Jeton d'accès à GET /metrics (Prometheus). Sans jeton, /metrics n'existe pas. */
    METRICS_TOKEN: z.string().min(16).optional(),
    /** Port des métriques des workers (même jeton). Sans port, pas d'écoute. */
    WORKERS_METRICS_PORT: z.coerce.number().int().min(1).max(65535).optional(),

    IP_HASH_SECRET: z.string().min(16).default(DEV_IP_HASH_SECRET),
    IP_STORAGE: z.enum(["full", "anonymized", "none"]).default("anonymized"),
    GEO_PROVIDER: z.enum(["maxmind", "ipapi", "none"]).default("ipapi"),
    GEOIP_DB_PATH: z.string().optional(),
    /** Bases facultatives, combinées à la première quand le fichier existe (`bun run geo:download`). */
    GEOIP_GEOLITE_DB_PATH: z.string().default("data/geo/geolite2-city.mmdb"),
    GEOIP_IP2LOCATION_DB_PATH: z.string().default("data/geo/ip2location-city.mmdb"),
    /** Base ASN (GeoLite2-ASN ou DB-IP ASN Lite) : réseau d'origine, détection des scanners. */
    GEOIP_ASN_DB_PATH: z.string().optional(),

    SAFE_BROWSING_API_KEY: z.string().optional(),
    ALLOW_PRIVATE_WEBHOOK_URLS: bool.default(false),

    // --- Protection anti-phishing ---------------------------------------------------
    /** Domaines de l'organisation à protéger contre l'imitation (entreprise.fr, …). */
    PROTECTED_DOMAINS: csv.default([]),
    /** Domaines de confiance : pas de signal heuristique (les flux de menaces restent appliqués). */
    SCAN_ALLOWLIST: csv.default([]),
    /** Domaines toujours bloqués. */
    SCAN_BLOCKLIST: csv.default([]),
    /** Au-delà de ce nombre de jours, les statistiques se lisent dans les agrégats quotidiens. */
    /** HTTPS des domaines personnalisés sur Render : clé d'API (secret) ; le service est posé par Render. */
    RENDER_API_KEY: z.string().min(1).optional(),
    RENDER_SERVICE_ID: z.string().min(1).optional(),
    ANALYTICS_ROLLUP_AFTER_DAYS: z.coerce.number().int().min(1).max(365).default(31),
    /** Fréquence de recalcul des agrégats du jour et de la veille (worker). */
    ANALYTICS_ROLLUP_MINUTES: z.coerce.number().int().min(1).max(1440).default(10),
    RISK_WARN_SCORE: z.coerce.number().int().min(1).max(100).default(30),
    RISK_BLOCK_SCORE: z.coerce.number().int().min(1).max(100).default(70),
    /** Analyse de la destination au moment du clic. */
    CLICK_PROTECTION: bool.default(true),
    CLICK_SCAN_TIMEOUT_MS: z.coerce.number().int().min(200).max(15_000).default(2_500),
    SCAN_CACHE_TTL_MINUTES: z.coerce.number().int().min(0).max(10_080).default(60),
    /** Analyse incomplète (sources injoignables) : laisser passer ou avertir. */
    SCAN_FAIL_MODE: z.enum(["open", "warn"]).default("open"),
    /**
     * Suivi des redirections : `shorteners` ne suit que les raccourcisseurs connus,
     * pour ne pas consommer les liens à usage unique (connexion magique, désinscription).
     */
    RESOLVE_REDIRECTS: z.enum(["always", "shorteners", "never"]).default("shorteners"),
    /** Flux texte (une URL par ligne) : `nom=url,nom2=url2`. */
    THREAT_FEEDS: z.string().default("openphish=https://openphish.com/feed.txt"),
    THREAT_FEED_REFRESH_MINUTES: z.coerce.number().int().min(5).max(1_440).default(30),
    /** Clé abuse.ch (gratuite) pour l'API URLhaus. */
    URLHAUS_AUTH_KEY: z.string().optional(),
    DOMAIN_AGE_CHECK: bool.default(true),
    RDAP_BASE_URL: z.url().default("https://rdap.org"),
    /** Gotenberg (captures d'écran isolées), ex. http://gotenberg:3000. */
    SCREENSHOT_URL: z.url().optional(),
    LINK_RESCAN_HOURS: z.coerce.number().int().min(1).max(720).default(24),
    ABUSE_REPORT_THRESHOLD: z.coerce.number().int().min(1).max(1_000).default(5),
    /** Collecteur de traces OTLP/HTTP (ADR-021) ; en-têtes dans OTEL_EXPORTER_OTLP_HEADERS. */
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
    OTEL_SERVICE_NAME: z.string().min(1).optional(),
    SECURITY_WEBHOOK_URL: z.url().optional(),
    SECURITY_WEBHOOK_SECRET: z.string().regex(/^whsec_[A-Za-z0-9+/=]+$/).optional(),

    // --- E-mail ---------------------------------------------------------------------
    /** smtp(s)://user:pass@host:port */
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().optional(),
    /** Adresse publique de la console : lien des e-mails d'invitation (sans elle, pas d'envoi). */
    CONSOLE_URL: z.url({ protocol: /^https?$/ }).optional(),
    /** Domaines dont les e-mails reçoivent une réponse du vérificateur (défaut : PROTECTED_DOMAINS). */
    CHECK_MAIL_ALLOWED_DOMAINS: csv.optional(),
    MAIL_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(60),
    /** Domaines dont les liens ne sont pas réécrits dans les e-mails. */
    REWRITE_SKIP_DOMAINS: csv.default([]),

    ANCHOR_CRON: z.string().default("0 * * * *"),
    ANCHOR_BATCH_SIZE: z.coerce.number().int().positive().max(50_000).default(10_000),
    ANCHOR_CHAIN: z.enum(ANCHOR_CHAINS).default("hardhat"),
    ANCHOR_RPC_URL: z.string().optional(),
    KLIO_REGISTRY_ADDRESS: hex(20).optional(),
    /** Clé « chaude » d'ancrage (rôle anchorer). L'owner du contrat doit être un multisig, hors du serveur. */
    KLIO_ANCHOR_KEY: hex(32).optional(),
    /**
     * Alternative à la clé : signataire distant compatible eth_sendTransaction (Web3Signer avec
     * AWS KMS / Azure Key Vault / HashiCorp Vault / YubiHSM, Clef…). La clé ne touche jamais Klio.
     */
    KLIO_ANCHOR_SIGNER_URL: z.string().url().optional(),
    /** Adresse du compte exposé par le signataire distant. */
    KLIO_ANCHOR_ADDRESS: hex(20).optional(),
    /** Obsolète : ancien nom de KLIO_ANCHOR_KEY (n'est plus une clé d'administration). */
    KLIO_REGISTRY_ADMIN_KEY: hex(32).optional(),
    /** Surveillance du contrat (minutes, 0 = désactivée). */
    REGISTRY_WATCH_MINUTES: z.coerce.number().int().min(0).max(1440).default(5),
    /** Bloc de déploiement : point de départ de la première surveillance. */
    KLIO_REGISTRY_FROM_BLOCK: z.coerce.bigint().nonnegative().optional(),
    /** Autres adresses d'ancrage légitimes (autres instances Klio), séparées par des virgules. */
    KLIO_TRUSTED_ANCHORERS: csv.default([]),
    REGISTRY_LOG_CHUNK: z.coerce.number().int().min(10).max(100_000).default(2_000),
});

export type Env = z.infer<typeof EnvSchema> & {
    trustProxy: boolean | number | string;
    anchoringOnChain: boolean;
    anchorSigner: { kind: "key"; privateKey: `0x${string}` } | { kind: "remote"; url: string; address: `0x${string}` } | null;
    threatFeeds: { name: string; url: string }[];
    checkMailDomains: string[];
};

export function parseThreatFeeds(raw: string): { name: string; url: string }[] {
    if (raw.trim() === "none") return [];
    return raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => {
            const eq = item.indexOf("=");
            const name = eq > 0 ? item.slice(0, eq).trim() : "";
            const url = eq > 0 ? item.slice(eq + 1).trim() : "";
            if (!/^[a-z0-9_-]{1,32}$/i.test(name) || !/^https?:\/\//.test(url)) {
                throw new Error(`THREAT_FEEDS: invalid entry "${item}" (expected name=https://…)`);
            }
            return { name: name.toLowerCase(), url };
        });
}

function parseTrustProxy(raw: string): boolean | number | string {
    if (raw === "true") return true;
    if (raw === "false" || raw === "") return false;
    if (/^\d+$/.test(raw)) return Number(raw);
    return raw;
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
    // Une variable vide (`FOO=`) est traitée comme absente.
    const cleaned = Object.fromEntries(
        Object.entries(source).filter(([, v]) => v !== undefined && v !== ""),
    );

    const result = EnvSchema.safeParse(cleaned);
    if (!result.success) {
        const issues = result.error.issues
            .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
            .join("\n");
        throw new Error(`Invalid configuration:\n${issues}`);
    }

    const env = result.data;

    if (env.NODE_ENV === "production" && env.IP_HASH_SECRET === DEV_IP_HASH_SECRET) {
        throw new Error("IP_HASH_SECRET must be set in production.");
    }
    if (env.GEO_PROVIDER === "maxmind" && !env.GEOIP_DB_PATH) {
        throw new Error("GEO_PROVIDER=maxmind requires GEOIP_DB_PATH (city .mmdb file, see `bun run geo:download`).");
    }

    const anchorKey = env.KLIO_ANCHOR_KEY ?? env.KLIO_REGISTRY_ADMIN_KEY;
    if (Boolean(env.KLIO_ANCHOR_SIGNER_URL) !== Boolean(env.KLIO_ANCHOR_ADDRESS)) {
        throw new Error("KLIO_ANCHOR_SIGNER_URL and KLIO_ANCHOR_ADDRESS must be set together.");
    }
    if (anchorKey && env.KLIO_ANCHOR_SIGNER_URL) {
        throw new Error("Set KLIO_ANCHOR_KEY or KLIO_ANCHOR_SIGNER_URL, not both.");
    }
    const anchorSigner: Env["anchorSigner"] = env.KLIO_ANCHOR_SIGNER_URL
        ? { kind: "remote", url: env.KLIO_ANCHOR_SIGNER_URL, address: env.KLIO_ANCHOR_ADDRESS as `0x${string}` }
        : anchorKey
          ? { kind: "key", privateKey: anchorKey as `0x${string}` }
          : null;
    const anchoringOnChain = Boolean(env.KLIO_REGISTRY_ADDRESS && anchorSigner);
    if (Boolean(env.KLIO_REGISTRY_ADDRESS) !== Boolean(anchorSigner)) {
        throw new Error("KLIO_REGISTRY_ADDRESS requires KLIO_ANCHOR_KEY or KLIO_ANCHOR_SIGNER_URL (and vice versa).");
    }

    if (env.RISK_WARN_SCORE >= env.RISK_BLOCK_SCORE) {
        throw new Error("RISK_WARN_SCORE must be lower than RISK_BLOCK_SCORE.");
    }
    // MAIL_FROM seul est inoffensif (aucun envoi) ; SMTP sans expéditeur ne l'est pas.
    if (env.SMTP_URL && !env.MAIL_FROM) {
        throw new Error("SMTP_URL requires MAIL_FROM (e.g. Klio <verif@example.com>).");
    }
    if (env.SECURITY_WEBHOOK_URL && !env.SECURITY_WEBHOOK_SECRET) {
        throw new Error("SECURITY_WEBHOOK_URL requires SECURITY_WEBHOOK_SECRET (whsec_…).");
    }

    return {
        ...env,
        trustProxy: parseTrustProxy(env.TRUST_PROXY),
        anchoringOnChain,
        anchorSigner,
        threatFeeds: parseThreatFeeds(env.THREAT_FEEDS),
        checkMailDomains: env.CHECK_MAIL_ALLOWED_DOMAINS ?? env.PROTECTED_DOMAINS,
    };
}
