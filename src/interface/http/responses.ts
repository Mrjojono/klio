/**
 * Schémas des réponses : ils documentent l'API (OpenAPI → types du frontend) et filtrent
 * à la sérialisation tout champ non déclaré (aucune fuite accidentelle).
 */
import { z } from "zod";
import { LinkStatus } from "../../domain/entities/Link";
import { DEVICE_TYPES } from "../../domain/routing";

/** Date en mémoire, chaîne ISO 8601 sur le réseau. */
export const DateTime = z.codec(z.iso.datetime(), z.date(), {
    decode: (s) => new Date(s),
    encode: (d) => d.toISOString(),
});
const NullableDate = DateTime.nullable();
const Verdict = z.enum(["ALLOW", "WARN", "BLOCK"]);
const SecurityAction = z.enum(["ALLOWED", "WARNED", "BYPASSED", "BLOCKED"]);
const Page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export const ErrorResponse = z.object({ error: z.object({ code: z.string(), message: z.string() }).loose() });

// --- Auth ---------------------------------------------------------------------------

export const SessionResponse = z.object({ required: z.boolean(), authenticated: z.boolean() });
export const LoginResponse = z.object({ authenticated: z.literal(true), expiresAt: NullableDate });
export const LogoutResponse = z.object({ authenticated: z.literal(false) });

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
    targetUrl: z.string(),
    title: z.string().nullable(),
    description: z.string().nullable(),
    imageUrl: z.string().nullable(),
    tags: z.array(z.string()),
    hasPassword: z.boolean(),
    routing: Routing.nullable(),
    trackConversions: z.boolean(),
    publicStats: z.boolean(),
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
    range: z.object({ from: DateTime, to: DateTime, includeBots: z.boolean(), interval: z.enum(["hour", "day"]) }),
    summary: z.object({
        clicks: z.number(),
        uniqueVisitors: z.number(),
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
    userAgent: z.string().nullable(),
    browser: z.string().nullable(),
    os: z.string().nullable(),
    device: z.string().nullable(),
    referer: z.string().nullable(),
    refererHost: z.string().nullable(),
    isBot: z.boolean(),
    destinationUrl: z.string().nullable(),
    variant: z.string().nullable(),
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
