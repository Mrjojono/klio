import { CITY_RISKS, GEO_SOURCES } from "../../domain/geo";
/**
 * Schémas des réponses : ils documentent l'API (OpenAPI → types du frontend) et filtrent
 * à la sérialisation tout champ non déclaré (aucune fuite accidentelle).
 */
import { z } from "zod";
import { REPORT_FREQUENCIES } from "../../domain/reports";
import { WORKSPACE_ROLES } from "../../domain/entities/Account";
import { SECURITY_MODES } from "../../domain/security/policy";
import { DIMENSIONS, INTERVALS } from "../../domain/analytics";
import { LinkStatus } from "../../domain/entities/Link";
import { DEVICE_TYPES } from "../../domain/routing";

/** Date en mémoire, chaîne ISO 8601 sur le réseau. */
export const DateTime = z.codec(z.iso.datetime(), z.date(), {
    decode: (s) => new Date(s),
    encode: (d) => d.toISOString(),
});
const NullableDate = DateTime.nullable();
const Verdict = z.enum(["ALLOW", "WARN", "BLOCK"]);
const SecurityAction = z.enum(["ALLOWED", "WARNED", "BYPASSED", "BLOCKED", "MONITORED"]);
const Page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export const ErrorResponse = z.object({ error: z.object({ code: z.string(), message: z.string() }).loose() });

// --- Auth ---------------------------------------------------------------------------

export const Role = z.enum(WORKSPACE_ROLES);

export const UserResponse = z.object({ id: z.string(), email: z.string(), name: z.string(), superAdmin: z.boolean() });

export const WorkspaceResponse = z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    createdAt: DateTime,
    /** Rôle de l'appelant dans ce workspace. */
    role: Role,
});
export const WorkspacePageResponse = Page(WorkspaceResponse);

export const SessionResponse = z.object({
    /** false en mode ouvert (ni ADMIN_API_KEY ni compte). */
    required: z.boolean(),
    authenticated: z.boolean(),
    /** Aucun compte : le premier se crée avec /api/auth/setup. */
    setupRequired: z.boolean(),
    /** Le premier compte exige ADMIN_API_KEY. */
    setupNeedsAdminKey: z.boolean(),
    signupEnabled: z.boolean(),
    /** L'envoi d'e-mails est configuré : « mot de passe oublié » fonctionne. */
    passwordResetEnabled: z.boolean(),
    method: z.enum(["user", "admin", "apiKey", "open"]).nullable(),
    user: UserResponse.nullable(),
    superAdmin: z.boolean(),
    workspaces: z.array(WorkspaceResponse),
});
export const ForgotResponse = z.object({ accepted: z.literal(true) });
export const LoginResponse = z.object({
    authenticated: z.literal(true),
    expiresAt: NullableDate,
    user: UserResponse.nullable(),
    /** Workspace à ouvrir (inscription, invitation acceptée). */
    workspaceId: z.string().nullable(),
});
export const LogoutResponse = z.object({ authenticated: z.literal(false) });

export const MemberResponse = z.object({
    userId: z.string(),
    email: z.string(),
    name: z.string(),
    role: Role,
    createdAt: DateTime,
});
export const MemberListResponse = z.object({ items: z.array(MemberResponse) });

export const InvitationResponse = z.object({
    id: z.string(),
    email: z.string(),
    role: Role,
    createdAt: DateTime,
    expiresAt: DateTime,
    /** Seulement à la création et au renvoi : jeton à transmettre à l'invité. */
    token: z.string().optional(),
    /** Avec le jeton : l'e-mail d'invitation est-il parti ? */
    emailed: z.boolean().optional(),
});
export const InvitationListResponse = z.object({ items: z.array(InvitationResponse) });

export const ApiKeyResponse = z.object({
    id: z.string(),
    name: z.string(),
    prefix: z.string(),
    role: Role,
    createdAt: DateTime,
    lastUsedAt: NullableDate,
    expiresAt: NullableDate,
    revokedAt: NullableDate,
    /** Seulement à la création : la clé complète, jamais réaffichée. */
    key: z.string().optional(),
});
export const ApiKeyListResponse = z.object({ items: z.array(ApiKeyResponse) });

// --- Liens --------------------------------------------------------------------------

const Routing = z.object({
    rules: z
        .array(
            z.object({
                url: z.string(),
                countries: z.array(z.string()).optional(),
                devices: z.array(z.enum(DEVICE_TYPES)).optional(),
                os: z.array(z.string()).optional(),
            }),
        )
        .optional(),
    variants: z.array(z.object({ url: z.string(), weight: z.number() })).optional(),
});

export const LinkResponse = z.object({
    id: z.string(),
    code: z.string(),
    shortUrl: z.string(),
    /** Domaine personnalisé (ADR-008) ; null : hôte principal. */
    domain: z.string().nullable(),
    /** Dossier de classement ; null : non classé. */
    folderId: z.string().nullable(),
    /** Lieu où le QR code est posé ; null : aucun. */
    qrPlaceId: z.string().nullable(),
    qrUrl: z.string(),
    targetUrl: z.string(),
    title: z.string().nullable(),
    description: z.string().nullable(),
    imageUrl: z.string().nullable(),
    tags: z.array(z.string()),
    hasPassword: z.boolean(),
    routing: Routing.nullable(),
    trackConversions: z.boolean(),
    publicStats: z.boolean(),
    /** null : le lien suit le mode de son workspace. */
    securityMode: z.enum(SECURITY_MODES).nullable(),
    expiresAt: NullableDate,
    maxClicks: z.number().nullable(),
    clickCount: z.number(),
    clicksRemaining: z.number().nullable(),
    status: z.enum(LinkStatus),
    security: z.object({
        riskScore: z.number().nullable(),
        lastScanAt: NullableDate,
        blockedReason: z.string().nullable(),
        blockedAt: NullableDate,
    }),
    webhookUrl: z.string().nullable(),
    webhookConfigured: z.boolean(),
    /** Présent une seule fois, à la création, quand Klio a généré le secret. */
    webhookSecret: z.string().optional(),
    createdAt: DateTime,
    updatedAt: DateTime,
});
export const LinkPageResponse = Page(LinkResponse);

export const BulkCreateResponse = z.object({
    results: z.array(
        z.object({
            index: z.number(),
            ok: z.boolean(),
            link: LinkResponse.optional(),
            error: z.object({ code: z.string(), message: z.string() }).optional(),
        }),
    ),
});

// --- Statistiques et clics ------------------------------------------------------------

const Breakdown = z.array(z.object({ value: z.string(), clicks: z.number() }));

export const LinkStatsResponse = z.object({
    link: z.object({
        id: z.string(),
        code: z.string(),
        status: z.enum(LinkStatus),
        clickCount: z.number(),
        maxClicks: z.number().nullable(),
        clicksRemaining: z.number().nullable(),
        createdAt: DateTime,
    }),
    range: z.object({ from: DateTime, to: DateTime, includeBots: z.boolean(), interval: z.enum(INTERVALS), timeZone: z.string() }),
    summary: z.object({
        clicks: z.number(),
        uniqueVisitors: z.number(),
        /** Long period read from daily aggregates: visitors are summed day by day. */
        uniqueVisitorsEstimated: z.boolean(),
        botClicks: z.number(),
        firstClickAt: NullableDate,
        lastClickAt: NullableDate,
    }),
    timeseries: z.array(z.object({ bucket: DateTime, clicks: z.number(), uniqueVisitors: z.number() })),
    breakdowns: z.object({
        country: Breakdown,
        city: Breakdown,
        browser: Breakdown,
        os: Breakdown,
        device: Breakdown,
        refererHost: Breakdown,
        variant: Breakdown,
        region: Breakdown,
        language: Breakdown,
        asOrg: Breakdown,
        network: Breakdown,
        utmSource: Breakdown,
        utmMedium: Breakdown,
        utmCampaign: Breakdown,
        cityRisk: Breakdown,
    }),
    conversions: z.object({
        totals: z.array(z.object({ type: z.string(), count: z.number(), currency: z.string().nullable(), amount: z.number() })),
        leads: z.number(),
        sales: z.number(),
        leadRate: z.number(),
        saleRate: z.number(),
    }),
    webhooks: z.object({
        total: z.number(),
        delivered: z.number(),
        failed: z.number(),
        pending: z.number(),
        lastDeliveryAt: NullableDate,
    }),
});

export const ClickResponse = z.object({
    id: z.string(),
    linkId: z.string(),
    clickedAt: z.iso.datetime(),
    ip: z.string().nullable(),
    ipHash: z.string().nullable(),
    country: z.string().nullable(),
    countryCode: z.string().nullable(),
    city: z.string().nullable(),
    region: z.string().nullable(),
    cityRisk: z.enum(CITY_RISKS).nullable().describe("How likely the city is wrong: it comes from the IP address"),
    timezone: z.string().nullable(),
    asn: z.number().nullable(),
    asOrg: z.string().nullable(),
    network: z.enum(["isp", "mobile", "hosting", "proxy"]).nullable().describe("hosting: data center, almost always an automated scanner"),
    language: z.string().nullable(),
    userAgent: z.string().nullable(),
    browser: z.string().nullable(),
    browserVersion: z.string().nullable(),
    os: z.string().nullable(),
    osVersion: z.string().nullable(),
    device: z.string().nullable(),
    deviceModel: z.string().nullable(),
    referer: z.string().nullable(),
    refererHost: z.string().nullable(),
    isBot: z.boolean(),
    destinationUrl: z.string().nullable(),
    variant: z.string().nullable(),
    utmSource: z.string().nullable(),
    utmMedium: z.string().nullable(),
    utmCampaign: z.string().nullable(),
    anchored: z.boolean(),
});
export const ClickPageResponse = Page(ClickResponse);

// --- Sécurité -----------------------------------------------------------------------

const Signal = z.object({
    source: z.string(),
    code: z.string(),
    score: z.number(),
    detail: z.string().optional(),
    critical: z.boolean().optional(),
});

export const ScanResponse = z.object({
    id: z.string(),
    url: z.string(),
    finalUrl: z.string().nullable(),
    verdict: Verdict,
    score: z.number(),
    signals: z.array(Signal),
    chain: z.array(z.object({ url: z.string(), status: z.number().nullable() })),
    incomplete: z.array(z.string()),
    trigger: z.string(),
    durationMs: z.number(),
    screenshotUrl: z.string().nullable(),
    createdAt: DateTime,
});

export const CheckBatchResponse = z.object({
    verdict: Verdict,
    score: z.number(),
    errors: z.number(),
    results: z.array(
        z.object({
            url: z.string(),
            verdict: Verdict.nullable(),
            score: z.number().nullable(),
            reasons: z.array(z.string()),
            finalUrl: z.string().nullable(),
            incomplete: z.array(z.string()),
            scanId: z.string().nullable(),
        }),
    ),
});

export const SecurityEventPageResponse = Page(
    z.object({
        id: z.string(),
        source: z.enum(["link", "safelink"]),
        linkId: z.string().nullable(),
        url: z.string(),
        host: z.string(),
        action: SecurityAction,
        score: z.number(),
        scanId: z.string().nullable(),
        createdAt: DateTime,
    }),
);

export const SecuritySummaryResponse = z.object({
    since: DateTime,
    byAction: z.record(SecurityAction, z.number()),
    topBlockedHosts: z.array(z.object({ host: z.string(), count: z.number() })),
});

export const AuditPageResponse = Page(
    z.object({
        id: z.string(),
        kind: z.string(),
        subjectType: z.string(),
        subjectId: z.string(),
        occurredAt: DateTime,
        payload: z.record(z.string(), z.unknown()),
        payloadDigest: z.string(),
        anchored: z.boolean(),
        anchorId: z.string().nullable(),
    }),
);

// --- Tableau de bord ----------------------------------------------------------------------

const Bucket = z.object({ bucket: DateTime, clicks: z.number(), uniqueVisitors: z.number() });

// --- Pics de clics (ADR-013) ----------------------------------------------------------

export const ClickSpikeResponse = z.object({
    id: z.string(),
    link: z.object({ code: z.string(), title: z.string().nullable(), targetUrl: z.string() }),
    startedAt: DateTime,
    lastSeenAt: DateTime,
    /** Null tant que le pic dure. */
    endedAt: NullableDate,
    /** Clics de la plus forte fenêtre de dix minutes, dont robots. */
    peakClicks: z.number(),
    peakBotClicks: z.number(),
    /** Moyenne par dix minutes avant le pic. */
    usualClicks: z.number(),
    topCountry: z.string().nullable(),
    topReferer: z.string().nullable(),
    topNetwork: z.string().nullable(),
    reviewedAt: NullableDate,
});
export const ClickSpikePageResponse = Page(ClickSpikeResponse);
export const ClickAlertSettingsResponse = z.object({
    enabled: z.boolean(),
    factor: z.number(),
    minClicks: z.number(),
    emailAdmins: z.boolean(),
});

// --- Dossiers et campagnes marketing --------------------------------------------------

export const FolderResponse = z.object({ id: z.string(), name: z.string(), linkCount: z.number().optional(), createdAt: DateTime });
export const QrPlaceResponse = z.object({ id: z.string(), name: z.string(), latitude: z.number(), longitude: z.number(), createdAt: DateTime });
export const QrPlacePageResponse = Page(QrPlaceResponse.extend({ linkCount: z.number(), clicks: z.number() }));
export const AccuracyResponse = z.object({
    from: DateTime,
    to: DateTime,
    /** Databases in use now. */
    sources: z.array(z.enum(GEO_SOURCES)),
    items: z.array(
        z.object({
            source: z.string().describe("A database, or combined: the position Klio keeps"),
            network: z.string().describe("all, or a network type"),
            clicks: z.number(),
            medianKm: z.number(),
            p90Km: z.number(),
            within50Km: z.number().describe("Share of clicks located less than 50 km from the real place"),
        }),
    ),
});
export const FolderListResponse = z.object({ items: z.array(FolderResponse) });

export const MarketingCampaignResponse = z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    startsAt: NullableDate,
    endsAt: NullableDate,
    linkCount: z.number().optional(),
    createdAt: DateTime,
    updatedAt: DateTime,
});
export const MarketingCampaignPageResponse = Page(MarketingCampaignResponse);
export const MarketingCampaignListResponse = z.object({ items: z.array(MarketingCampaignResponse) });

const CampaignConversions = z.object({
    totals: z.array(z.object({ type: z.string(), count: z.number(), currency: z.string().nullable(), amount: z.number() })),
    leads: z.number(),
    sales: z.number(),
    leadRate: z.number(),
    saleRate: z.number(),
});
const StatsRange = z.object({ from: DateTime, to: DateTime, includeBots: z.boolean(), interval: z.enum(INTERVALS), timeZone: z.string() });
const Series = z.array(z.object({ bucket: DateTime, clicks: z.number(), uniqueVisitors: z.number() }));
const Summary = z.object({
    clicks: z.number(),
    uniqueVisitors: z.number(),
    uniqueVisitorsEstimated: z.boolean(),
    botClicks: z.number(),
    firstClickAt: NullableDate,
    lastClickAt: NullableDate,
});
const TopLinkRow = z.object({ linkId: z.string(), code: z.string(), targetUrl: z.string(), clicks: z.number(), uniqueVisitors: z.number() });

export const MarketingCampaignStatsResponse = z.object({
    campaign: MarketingCampaignResponse,
    range: StatsRange,
    summary: Summary,
    timeseries: Series,
    conversions: CampaignConversions,
    links: z.array(TopLinkRow),
});

export const MarketingCampaignCompareResponse = z.object({
    range: StatsRange,
    items: z.array(z.object({ campaign: MarketingCampaignResponse, summary: Summary, timeseries: Series, conversions: CampaignConversions })),
});

const Money = z.object({ currency: z.string().nullable(), amount: z.number().describe("In the smallest unit of the currency: cents for EUR, whole francs for XOF") });
const ConversionCounts = z.object({
    leads: z.number(),
    sales: z.number(),
    custom: z.number(),
    /** Sales only, one entry per currency. */
    revenue: z.array(Money),
});
export const ConversionsByResponse = z.object({
    dimension: z.enum(DIMENSIONS),
    totals: ConversionCounts,
    /** `clicks`: clicks of the same period. A conversion may come from an earlier click. */
    items: z.array(ConversionCounts.extend({ value: z.string(), clicks: z.number() })),
    hasMore: z.boolean(),
});

export const BreakdownPageResponse = z.object({
    dimension: z.enum(DIMENSIONS),
    items: z.array(z.object({ value: z.string(), clicks: z.number() })),
    hasMore: z.boolean(),
});

export const TopLinkPageResponse = z.object({
    items: z.array(z.object({ linkId: z.string(), code: z.string(), targetUrl: z.string(), clicks: z.number(), uniqueVisitors: z.number() })),
    hasMore: z.boolean(),
});

/** Lieux des clics : position approximative (IP), ou pays seul sans coordonnées. */
export const PlacesResponse = z.object({
    places: z.array(
        z.object({
            countryCode: z.string().nullable(),
            country: z.string().nullable(),
            city: z.string().nullable(),
            /** Rounded to 0.1 degree; null when only the country is known. */
            latitude: z.number().nullable(),
            longitude: z.number().nullable(),
            clicks: z.number(),
        }),
    ),
    located: z.number(),
    unlocated: z.number(),
    hasMore: z.boolean(),
    /** IP location databases in use, to credit next to the map. */
    sources: z.array(z.enum(GEO_SOURCES)),
});

export const OverviewResponse = z.object({
    range: z.object({ from: DateTime, to: DateTime, includeBots: z.boolean(), interval: z.enum(INTERVALS), timeZone: z.string() }),
    summary: LinkStatsResponse.shape.summary,
    previous: z.object({ clicks: z.number(), uniqueVisitors: z.number() }),
    /** events: exact, from raw clicks; daily: from daily aggregates (long periods). */
    source: z.enum(["events", "daily"]),
    timeseries: z.array(Bucket),
    /** Previous period of the same length: overlays `timeseries` by position. */
    previousTimeseries: z.array(Bucket),
    links: z.object({ total: z.number(), active: z.number(), disabled: z.number(), expired: z.number(), blocked: z.number() }),
    topLinks: z.array(
        z.object({ linkId: z.string(), code: z.string(), targetUrl: z.string(), clicks: z.number(), uniqueVisitors: z.number() }),
    ),
    /** Premières valeurs de chaque dimension. */
    breakdowns: LinkStatsResponse.shape.breakdowns,
});

/** Tâche mise en file (202). */
export const QueuedResponse = z.object({ queued: z.literal(true) });

// --- Webhooks et conversions --------------------------------------------------------------

export const DeliveryResponse = z.object({
    id: z.string(),
    event: z.string(),
    endpointId: z.string().nullable(),
    clickId: z.string().nullable(),
    status: z.enum(["PENDING", "DELIVERED", "FAILED"]),
    attempts: z.number(),
    lastStatusCode: z.number().nullable(),
    lastError: z.string().nullable(),
    deliveredAt: NullableDate,
    createdAt: DateTime,
    payload: z.record(z.string(), z.unknown()),
});
export const DeliveryPageResponse = Page(DeliveryResponse);
export const WorkspaceDeliveryPageResponse = Page(DeliveryResponse.extend({ linkCode: z.string().nullable(), endpointHost: z.string().nullable() }));

export const WebhookReliabilityResponse = z.object({
    since: DateTime,
    total: z.number(),
    delivered: z.number(),
    failed: z.number(),
    pending: z.number(),
    successRate: z.number().nullable(),
    avgAttempts: z.number().nullable(),
    lastFailureAt: NullableDate,
    failingLinks: z.array(z.object({ linkId: z.string(), code: z.string(), failed: z.number() })),
});

export const ConversionResponse = z.object({
    id: z.string(),
    linkId: z.string(),
    clickId: z.string(),
    type: z.enum(["LEAD", "SALE", "CUSTOM"]),
    name: z.string().nullable(),
    amount: z.number().nullable(),
    currency: z.string().nullable(),
    externalId: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).nullable(),
    createdAt: DateTime,
});
export const ConversionPageResponse = Page(ConversionResponse);

// --- Ancrage, flux de menaces, registre --------------------------------------------------

export const AnchorResponse = z.object({
    id: z.string(),
    merkleRoot: z.string(),
    leafCount: z.number(),
    fromClickedAt: NullableDate,
    toClickedAt: NullableDate,
    status: z.string(),
    chainId: z.number().nullable(),
    contractAddress: z.string().nullable(),
    txHash: z.string().nullable(),
    blockNumber: z.string().nullable(),
    anchoredAt: NullableDate,
    explorerUrl: z.string().nullable(),
    error: z.string().nullable(),
    auditCount: z.number(),
    createdAt: DateTime,
});
export const AnchorPageResponse = Page(AnchorResponse);

export const FeedsResponse = z.object({
    feeds: z.array(z.object({ name: z.string(), entries: z.number(), syncedAt: z.string().nullable() })),
});

const RegistryConfigured = z.object({
    configured: z.literal(true),
    chainId: z.number(),
    contractAddress: z.string(),
    owner: z.string(),
    pendingOwner: z.string().nullable(),
    anchorer: z.string(),
    anchorerEnabled: z.boolean(),
    ownerIsHotKey: z.boolean(),
    watchedUpToBlock: z.string().nullable(),
});
/** `configured: false` : aucun contrat, racines horodatées en base seulement. */
export const RegistryResponse = z.discriminatedUnion("configured", [
    RegistryConfigured,
    z.object({ configured: z.literal(false) }),
]);

export const ScanLinkResponse = z.object({
    link: LinkResponse,
    blocked: z.boolean(),
    riskScore: z.number().nullable(),
    scans: z.array(ScanResponse),
});

// --- Signalements --------------------------------------------------------------------------

/** Sans ipHash ni contact : le contact du signaleur reste en base, pas dans la console. */
export const AbuseReportPageResponse = Page(
    z.object({
        id: z.string(),
        linkId: z.string(),
        linkCode: z.string().nullable().describe("Short code of the reported link (null if it was deleted)"),
        reason: z.enum(["phishing", "malware", "spam", "scam", "other"]),
        details: z.string().nullable(),
        status: z.enum(["OPEN", "DISMISSED", "ACTIONED"]),
        resolution: z.string().nullable(),
        createdAt: DateTime,
        resolvedAt: NullableDate,
    }),
);
export const ResolveAbuseResponse = z.object({ resolved: z.number() });

// --- Campagnes -----------------------------------------------------------------------------

export const CampaignResponse = z.object({
    id: z.string(),
    name: z.string(),
    status: z.enum(["DRAFT", "RUNNING", "ENDED"]),
    subject: z.string(),
    fromName: z.string(),
    fromEmail: z.string(),
    trainingUrl: z.string().nullable(),
    anonymized: z.boolean(),
    authorizedBy: z.string(),
    employeesInformedAt: DateTime,
    createdAt: DateTime,
    launchedAt: NullableDate,
    endedAt: NullableDate,
});
export const CampaignPageResponse = Page(CampaignResponse);

const CampaignCounts = z.object({
    targets: z.number(),
    sent: z.number(),
    opened: z.number(),
    clicked: z.number(),
    reported: z.number(),
});

export const CampaignDetailResponse = CampaignResponse.extend({
    stats: CampaignCounts.extend({
        byDepartment: z.array(CampaignCounts.extend({ department: z.string().nullable() })),
        rates: z.object({ opened: z.number(), clicked: z.number(), reported: z.number() }),
    }),
});

export const CampaignTargetPageResponse = Page(
    z.object({
        id: z.string(),
        campaignId: z.string(),
        email: z.string(),
        firstName: z.string().nullable(),
        department: z.string().nullable(),
        sentAt: NullableDate,
        sendError: z.string().nullable(),
        openedAt: NullableDate,
        clickedAt: NullableDate,
        clickCount: z.number(),
        reportedAt: NullableDate,
        createdAt: DateTime,
    }),
);
export const AddTargetsResponse = z.object({ added: z.number() });
export const LaunchResponse = z.object({ queued: z.number() });

export const AuditProofResponse = z.object({
    leafEncoding: z.string(),
    digestEncoding: z.string(),
    entry: z.object({
        id: z.string(),
        kind: z.string(),
        subjectType: z.string(),
        subjectId: z.string(),
        occurredAt: DateTime,
        occurredAtMs: z.number(),
        payload: z.record(z.string(), z.unknown()),
        payloadDigest: z.string(),
    }),
    leaf: z.string(),
    leafIndex: z.number(),
    proof: z.array(z.string()),
    root: z.string(),
    payloadIntact: z.boolean(),
    entryIntact: z.boolean(),
    validProof: z.boolean(),
    onChain: z.object({ anchoredAt: NullableDate, verified: z.boolean() }).nullable(),
    anchor: AnchorResponse,
});

// --- Rapport de preuves (ADR-016) ---------------------------------------------------

const Verification = z.enum(["intact", "altered", "pending"]);
const Inclusion = z.object({ anchorId: z.string(), leaf: z.string(), leafIndex: z.number(), proof: z.array(z.string()) }).nullable();

export const EvidenceResponse = z.object({
    format: z.string(),
    generatedAt: DateTime,
    encodings: z.object({ click: z.string(), audit: z.string(), auditDigest: z.string(), merkle: z.string() }),
    link: z.object({ code: z.string(), title: z.string().nullable(), targetUrl: z.string(), status: z.enum(LinkStatus), createdAt: DateTime }),
    period: z.object({ from: DateTime, to: DateTime }),
    registry: z.object({ chainId: z.number(), contractAddress: z.string() }).nullable(),
    summary: z.object({
        clicks: z.number(),
        truncated: z.boolean(),
        history: z.number(),
        intact: z.number(),
        altered: z.number(),
        pending: z.number(),
        batches: z.number(),
        batchesOnChain: z.number(),
    }),
    anchors: z.array(AnchorResponse.extend({ batchIntact: z.boolean(), onChain: z.boolean().nullable() })),
    clicks: z.array(
        z.object({
            clickId: z.string(),
            linkCode: z.string(),
            clickedAtMs: z.number(),
            ipHash: z.string().nullable(),
            countryCode: z.string().nullable(),
            destinationUrl: z.string().nullable(),
            isBot: z.boolean(),
            inclusion: Inclusion,
            verdict: Verification,
        }),
    ),
    history: z.array(
        z.object({
            entryId: z.string(),
            kind: z.string(),
            subjectId: z.string(),
            occurredAtMs: z.number(),
            payload: z.record(z.string(), z.unknown()),
            payloadDigest: z.string(),
            inclusion: Inclusion,
            verdict: Verification,
        }),
    ),
});

// --- Politique de sécurité (ADR-007) ------------------------------------------------

export const SecurityPolicyResponse = z.object({
    mode: z.enum(SECURITY_MODES),
    protectedDomains: z.array(z.string()),
    allowlist: z.array(z.string()),
    blocklist: z.array(z.string()),
    /** Aucune politique enregistrée : le workspace suit le réglage du serveur. */
    inherited: z.boolean(),
    serverDefault: z.enum(SECURITY_MODES),
    updatedAt: NullableDate,
});

// --- Règles de détection (ADR-010) ---------------------------------------------------

const BrandsResponse = z.record(z.string(), z.array(z.string()));
export const DetectionRulesResponse = z.object({
    /** Règles communes à toute la plateforme (modifiables par un administrateur de la plateforme). */
    platform: z.object({
        brands: BrandsResponse,
        phishingWords: z.array(z.string()),
        riskySuffixes: z.array(z.string()),
        confusables: z.record(z.string(), z.string()),
        shorteners: z.array(z.string()),
        networks: z.object({ hosting: z.array(z.string()), mobile: z.array(z.string()) }),
        passwordWords: z.array(z.string()),
        scores: z.record(z.string(), z.number()),
        limits: z.record(z.string(), z.number()),
        updatedAt: NullableDate,
    }),
    /** Ajouts du workspace : ils s'ajoutent aux règles communes sans les modifier. */
    workspace: z.object({
        brands: BrandsResponse,
        phishingWords: z.array(z.string()),
        riskySuffixes: z.array(z.string()),
        scores: z.record(z.string(), z.number()),
        updatedAt: NullableDate,
    }),
    canEditPlatform: z.boolean(),
});

// --- Domaines personnalisés (ADR-008) ------------------------------------------------

export const DomainResponse = z.object({
    id: z.string(),
    hostname: z.string(),
    verified: z.boolean(),
    verifiedAt: NullableDate,
    lastCheckedAt: NullableDate,
    lastError: z.string().nullable(),
    rootRedirectUrl: z.string().nullable(),
    createdAt: DateTime,
    /** Enregistrements à créer chez l'hébergeur DNS. */
    dns: z.object({
        txt: z.object({ name: z.string(), value: z.string() }),
        cname: z.object({ name: z.string(), target: z.string() }),
    }),
    https: z.object({
        managed: z.boolean().describe("true: Klio registers the domain with its host, which issues the certificate"),
        status: z.enum(["attached", "pending", "error"]).nullable(),
        error: z.string().nullable(),
    }),
});
export const DomainListResponse = z.object({ items: z.array(DomainResponse) });

export const ReportScheduleResponse = z.object({
    id: z.string(),
    campaignId: z.string().nullable(),
    folderId: z.string().nullable(),
    scopeName: z.string().nullable(),
    frequency: z.enum(REPORT_FREQUENCIES),
    timeZone: z.string(),
    sendHour: z.number(),
    recipients: z.array(z.object({ userId: z.string(), name: z.string(), email: z.string() })),
    nextRunAt: DateTime,
    lastSentAt: DateTime.nullable(),
    lastError: z.string().nullable(),
    createdAt: DateTime,
});
export const ReportScheduleListResponse = z.object({ items: z.array(ReportScheduleResponse), emailConfigured: z.boolean() });

export const WebhookAlertSettingsResponse = z.object({ enabled: z.boolean(), threshold: z.number(), emailAdmins: z.boolean() });
export const WebhookOutageListResponse = z.object({
    items: z.array(
        z.object({
            id: z.string(),
            linkId: z.string().nullable(),
            endpointId: z.string().nullable(),
            code: z.string().nullable(),
            endpointHost: z.string().nullable(),
            startedAt: DateTime,
            failedCount: z.number(),
            lastStatusCode: z.number().nullable(),
            lastError: z.string().nullable(),
        }),
    ),
});

export const WebhookEndpointResponse = z.object({
    id: z.string(),
    url: z.string(),
    events: z.array(z.string()),
    enabled: z.boolean(),
    createdAt: DateTime,
});
/** Le secret de signature, rendu seulement à la création. */
export const CreatedWebhookEndpointResponse = WebhookEndpointResponse.extend({ secret: z.string() });
export const WebhookEndpointListResponse = z.object({ items: z.array(WebhookEndpointResponse) });
