import { MAX_AREA_POINTS, parseArea } from "../../domain/area";
import { SECURITY_MODES } from "../../domain/security/policy";
import { z } from "zod";
import { ConversionType } from "../../domain/entities/Conversion";
import { LinkStatus } from "../../domain/entities/Link";
import { DeliveryStatus, WEBHOOK_EVENTS } from "../../domain/entities/WebhookDelivery";
import { DEVICE_TYPES } from "../../domain/routing";
import { AUDIT_KINDS } from "../../domain/entities/Audit";
import { DIMENSIONS, INTERVALS } from "../../domain/analytics";
import { isTimeZone } from "../../shared/timeZone";
import { REPORT_FREQUENCIES } from "../../domain/reports";

export const HttpUrl = z.url({ protocol: /^https?$/ }).max(2048);
const IsoDate = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const Hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/) as unknown as z.ZodType<`0x${string}`>;

export const RoutingSchema = z
    .object({
        rules: z
            .array(
                z
                    .object({
                        url: HttpUrl,
                        countries: z
                            .array(z.string().length(2).transform((c) => c.toUpperCase()))
                            .max(250)
                            .optional(),
                        devices: z.array(z.enum(DEVICE_TYPES)).optional(),
                        os: z
                            .array(z.string().min(1).max(20).transform((o) => o.toLowerCase()))
                            .max(10)
                            .optional(),
                    })
                    .refine((r) => r.countries?.length || r.devices?.length || r.os?.length, {
                        message: "A rule needs at least one condition (countries, devices or os)",
                    }),
            )
            .max(20)
            .optional(),
        variants: z
            .array(z.object({ url: HttpUrl, weight: z.number().int().min(1).max(100) }))
            .min(2)
            .max(10)
            .optional(),
    })
    .describe("Routing: country/device/OS rules (first match wins), then weighted A/B variants");

export const SecurityModeSchema = z.enum(SECURITY_MODES);

const Tags = z.array(z.string().trim().min(1).max(50)).max(20);
const Text = (max: number) => z.string().trim().min(1).max(max);

export const CreateLinkBody = z.object({
    targetUrl: HttpUrl,
    alias: z.string().optional().describe("Custom code, 3 to 64 characters [A-Za-z0-9_-]"),
    title: Text(200).optional().describe("Preview title (Open Graph) shown by social networks"),
    description: Text(500).optional(),
    imageUrl: HttpUrl.optional(),
    tags: Tags.optional(),
    password: z.string().min(4).max(128).optional(),
    utm: z
        .object({
            source: Text(100).optional(),
            medium: Text(100).optional(),
            campaign: Text(100).optional(),
            term: Text(100).optional(),
            content: Text(100).optional(),
        })
        .optional(),
    routing: RoutingSchema.optional(),
    trackConversions: z.boolean().optional(),
    publicStats: z.boolean().optional(),
    securityMode: SecurityModeSchema.nullable().optional().describe("Overrides the workspace security mode (ADMIN role); null: inherit"),
    domain: z.string().max(253).nullable().optional().describe("Verified custom domain of the workspace, e.g. go.example.com"),
    folderId: z.uuid().nullable().optional().describe("Folder of this workspace; null: unfiled"),
    qrPlaceId: z.uuid().nullable().optional().describe("Place where the QR code of this link is displayed"),
    expiresAt: IsoDate.optional(),
    maxClicks: z.number().int().positive().optional(),
    webhookUrl: HttpUrl.optional(),
    webhookSecret: z.string().min(16).max(200).optional().describe("Generated automatically when omitted"),
});

export const BulkCreateBody = z.object({ links: z.array(CreateLinkBody).min(1).max(100) });

export const UpdateLinkBody = z
    .object({
        targetUrl: HttpUrl.optional(),
        title: Text(200).nullable().optional(),
        description: Text(500).nullable().optional(),
        imageUrl: HttpUrl.nullable().optional(),
        tags: Tags.optional(),
        password: z.string().min(4).max(128).nullable().optional(),
        routing: RoutingSchema.nullable().optional(),
        trackConversions: z.boolean().optional(),
        publicStats: z.boolean().optional(),
        securityMode: SecurityModeSchema.nullable().optional().describe("ADMIN role; null: inherit the workspace mode"),
        domain: z.string().max(253).nullable().optional().describe("Verified custom domain; null: Klio's own host"),
        folderId: z.uuid().nullable().optional().describe("Folder of this workspace; null: unfiled"),
        qrPlaceId: z.uuid().nullable().optional().describe("Place where the QR code is displayed; null: none"),
        expiresAt: IsoDate.nullable().optional(),
        maxClicks: z.number().int().positive().nullable().optional(),
        status: z.enum(LinkStatus).optional(),
    })
    .describe("Omitted field: unchanged. Field set to null: cleared.");

export const LinkParams = z.object({ ref: z.string().min(1).max(64).describe("id (UUID) or short code") });

const Limit = (max: number, dflt: number) => z.coerce.number().int().min(1).max(max).default(dflt);

/** Liste séparée par des virgules, 100 valeurs au plus (une page). */
const ListOf = <T extends z.ZodType<unknown, string>>(item: T) =>
    z
        .string()
        .max(8_000)
        .transform((s) => s.split(",").filter(Boolean))
        .pipe(z.array(item).max(100))
        .optional();

export const ListLinksQuery = z.object({
    codes: ListOf(z.string().max(64)).describe("Only these short codes, separated by commas (up to 100)"),
    limit: Limit(100, 50),
    cursor: z.string().optional(),
    status: z.enum(LinkStatus).optional(),
    tag: z.string().max(50).optional(),
    q: z.string().max(200).optional(),
    folderId: z.union([z.uuid(), z.literal("none")]).optional().describe("Folder id, or none: unfiled links"),
    campaignId: z.uuid().optional().describe("Marketing campaign id"),
    qrPlaceId: z.uuid().optional().describe("QR place id"),
});

const TimeZone = z
    .string()
    .max(64)
    .refine(isTimeZone, "Unknown time zone")
    .describe("IANA time zone for days, weeks and months, e.g. Europe/Paris (default: UTC)")
    .optional();

export const StatsQuery = z.object({
    tz: TimeZone,
    from: IsoDate.optional(),
    to: IsoDate.optional(),
    interval: z.enum(INTERVALS).optional(),
    includeBots: z.stringbool().default(false),
    limit: Limit(50, 10),
});

/** Filtres cumulables, un par dimension : `?country=France&device=mobile`. « unknown » : donnée absente. */
const FilterValue = z.string().min(1).max(500).optional();
export const DimensionFilters = z.object(
    Object.fromEntries(DIMENSIONS.map((d) => [d, FilterValue])) as Record<(typeof DIMENSIONS)[number], typeof FilterValue>,
);

/** Zone dessinée sur la carte. */
const AreaFilter = z
    .string()
    .max(1_500)
    .transform((text, ctx) => {
        const area = parseArea(text);
        if (!area) ctx.addIssue({ code: "custom", message: `Expected 3 to ${MAX_AREA_POINTS} points as "longitude,latitude" separated by ";"` });
        return area ?? z.NEVER;
    })
    .optional()
    .describe('Map area: a polygon as "longitude,latitude" points separated by ";". Clicks without a position are left out.');

/** Statistiques du workspace, restreintes au besoin à un dossier, une campagne ou un lien, et filtrées. */
export const OverviewQuery = StatsQuery.extend({
    ...DimensionFilters.shape,
    area: AreaFilter,
    folderId: z.uuid().optional(),
    qrPlaceId: z.uuid().optional(),
    campaignId: z.uuid().optional(),
    linkId: z.uuid().optional(),
});

/** Répartition complète d'une dimension, page par page (« voir tout »). */
export const BreakdownQuery = OverviewQuery.omit({ interval: true, limit: true }).extend({
    dimension: z.enum(DIMENSIONS),
    limit: Limit(100, 50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

/** Lieux des clics pour la carte. */
export const PlacesQuery = OverviewQuery.omit({ interval: true, limit: true }).extend({ limit: Limit(1000, 500) });

/** Exports des lieux et des clics, avec les filtres de la page. */
export const AnalyticsExportQuery = OverviewQuery.omit({ interval: true, limit: true });

/** Même répartition en fichier : les 10 000 premières valeurs. */
export const BreakdownExportQuery = BreakdownQuery.omit({ limit: true, offset: true });

export const TopLinksQuery = OverviewQuery.omit({ interval: true, limit: true }).extend({
    limit: Limit(100, 50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const EvidenceQuery = z.object({
    from: IsoDate.optional().describe("Default: creation of the link"),
    to: IsoDate.optional().describe("Default: now"),
});

export const ClicksQuery = z.object({
    limit: Limit(500, 100),
    cursor: z.string().optional(),
    from: IsoDate.optional(),
    to: IsoDate.optional(),
    includeBots: z.stringbool().default(false),
});

export const ExportQuery = ClicksQuery.omit({ limit: true, cursor: true });

export const PageQuery = z.object({ limit: Limit(100, 20), cursor: z.string().optional() });

export const DeliveriesQuery = PageQuery.extend({ status: z.enum(DeliveryStatus).optional() });

export const WebhookBody = z.object({
    url: HttpUrl,
    secret: z.string().min(16).max(200).optional(),
});

/** `webhook.test` ne s'abonne pas : il est envoyé à la demande. */
const SubscribedEvents = z.array(z.enum(WEBHOOK_EVENTS).exclude(["webhook.test"])).min(1).transform((e) => [...new Set(e)]);

export const WebhookEndpointBody = z.object({ url: HttpUrl, events: SubscribedEvents, enabled: z.boolean().default(true) });
export const WebhookEndpointPatch = z.object({ url: HttpUrl.optional(), events: SubscribedEvents.optional(), enabled: z.boolean().optional() });

/** Codes ISO 4217 connus du moteur JavaScript. */
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

export const ConversionBody = z.object({
    clickId: z.uuid().describe("Value of the klio_id parameter received on the destination page"),
    type: z.enum(ConversionType),
    name: Text(100).optional(),
    amount: z.number().int().min(0).optional().describe("In the smallest unit of the currency: 4990 for 49.90 EUR, 5000 for 5000 XOF (no cents)"),
    currency: z
        .string()
        .length(3)
        .refine((c) => CURRENCIES.has(c.toUpperCase()), "Unknown ISO 4217 currency code")
        .optional(),
    externalId: Text(200).optional().describe("Client-side identifier: makes the call idempotent"),
    metadata: z.record(z.string(), z.unknown()).optional(),
});

export const ConversionsQuery = PageQuery.extend({ type: z.enum(ConversionType).optional() });

export const IdParams = z.object({ id: z.uuid() });

export const QrQuery = z.object({
    format: z.enum(["png", "svg"]).default("png"),
    size: z.coerce.number().int().min(64).max(2048).default(256),
});

export const VerifyBody = z.object({
    root: Hex32,
    leaf: Hex32,
    proof: z.array(Hex32).max(64),
});

export const ReportQuery = z.object({ limit: Limit(5_000, 1_000), cursor: z.string().optional() });

export const EventsQuery = z.object({
    link: z.string().optional().describe("id or code: filter on one link"),
    ...DimensionFilters.shape,
    area: AreaFilter,
    linkId: z.uuid().optional(),
    qrPlaceId: z.uuid().optional(),
    folderId: z.uuid().optional(),
    campaignId: z.uuid().optional(),
    includeBots: z.stringbool().default(true),
});

// --- Sécurité ----------------------------------------------------------------------

export const CheckBody = z.object({
    url: HttpUrl,
    screenshot: z.boolean().default(true).describe("Screenshot (requires SCREENSHOT_URL)"),
});

export const CheckBatchBody = z.object({
    urls: z.array(z.string().max(4_096)).min(1).max(50),
    /** Budget total pour le lot (la passerelle mail ne doit pas attendre). */
    timeoutMs: z.coerce.number().int().min(200).max(15_000).default(4_000),
    /** `policy` : redirections suivies seulement pour les raccourcisseurs (évite de consommer les liens à usage unique). */
    resolveRedirects: z.enum(["policy", "always"]).default("policy"),
});

export const SafeLinksBody = z.object({
    urls: z.array(HttpUrl).min(1).max(500),
});

export const SecurityEventsQuery = PageQuery.extend({
    action: z.enum(["ALLOWED", "WARNED", "BYPASSED", "BLOCKED", "MONITORED"]).optional(),
    linkId: z.uuid().optional(),
});

export const SummaryQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(7) });

export const AbuseReportBody = z.object({
    reason: z.enum(["phishing", "malware", "spam", "scam", "other"]),
    details: z.string().trim().max(2_000).optional(),
    contact: z.string().trim().max(200).optional(),
});

export const AbuseReportsQuery = PageQuery.extend({
    status: z.enum(["OPEN", "DISMISSED", "ACTIONED"]).optional(),
    linkId: z.uuid().optional(),
});

export const ResolveAbuseBody = z.object({
    action: z.enum(["dismiss", "block"]),
    note: z.string().trim().max(500).optional(),
});

// --- Campagnes de sensibilisation -----------------------------------------------------

export const CampaignBody = z.object({
    name: Text(200),
    subject: Text(300),
    fromName: Text(100),
    fromEmail: z.email(),
    html: z.string().min(1).max(200_000).describe("Variables : {{firstName}} {{email}} {{department}} {{link}} {{trackingPixel}}"),
    text: z.string().max(100_000).optional(),
    trainingUrl: HttpUrl.optional().describe("External training page; otherwise the built-in page"),
    anonymized: z.boolean().default(true).describe("Aggregated results only (recommended)"),
    authorizedBy: Text(200).describe("Who authorized the exercise (management, CISO)"),
    employeesInformedAt: IsoDate.describe("Date employees were informed that exercises take place"),
});

export const CampaignTargetsBody = z.object({
    targets: z
        .array(
            z.object({
                email: z.email(),
                firstName: Text(100).optional(),
                department: Text(100).optional(),
            }),
        )
        .min(1)
        .max(5_000),
});

export const AuditQuery = PageQuery.extend({
    kind: z.enum(AUDIT_KINDS).optional(),
    subjectId: z.string().max(200).optional().describe("id of the link, scan, report…"),
});

// --- Dossiers et campagnes marketing --------------------------------------------------

const GroupName = z.string().trim().min(1).max(100);

export const QrPlaceBody = z.object({
    name: GroupName,
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
});
export const QrPlaceListQuery = z.object({
    limit: Limit(100, 50),
    cursor: z.string().optional(),
    q: z.string().max(200).optional(),
    ids: ListOf(z.uuid()).describe("Only these places, separated by commas (up to 100)"),
});
export const QrPlacePatch = QrPlaceBody.partial();
export const AccuracyQuery = z.object({ from: IsoDate.optional(), to: IsoDate.optional() });
export const FolderBody = z.object({ name: GroupName });

export const MarketingCampaignBody = z.object({
    name: GroupName,
    description: z.string().trim().max(1000).nullable().optional(),
    startsAt: IsoDate.nullable().optional(),
    endsAt: IsoDate.nullable().optional(),
});

export const MarketingCampaignPatch = MarketingCampaignBody.partial();

export const CampaignLinksBody = z.object({
    add: z.array(z.string().min(1).max(64)).max(500).optional().describe("Link ids or short codes"),
    remove: z.array(z.string().min(1).max(64)).max(500).optional(),
});

export const ClickSpikesQuery = PageQuery.extend({
    status: z.enum(["open", "reviewed"]).optional(),
    from: IsoDate.optional().describe("Only spikes still active at or after this date"),
    to: IsoDate.optional().describe("Only spikes that started before this date"),
    linkId: z.uuid().optional(),
    folderId: z.uuid().optional(),
    campaignId: z.uuid().optional(),
});
export const ClickAlertSettingsBody = z.object({
    enabled: z.boolean(),
    /** Alerte à partir de N fois le trafic habituel du lien… */
    factor: z.number().int().min(2).max(1_000),
    /** …et d'au moins ce nombre de clics en dix minutes. */
    minClicks: z.number().int().min(10).max(1_000_000),
    emailAdmins: z.boolean(),
});

export const WebhookAlertSettingsBody = z.object({
    enabled: z.boolean(),
    /** Échecs définitifs d'affilée avant l'alerte. */
    threshold: z.number().int().min(1).max(50),
    emailAdmins: z.boolean(),
});

export const ReportScheduleBody = z.object({
    campaignId: z.uuid().nullish(),
    folderId: z.uuid().nullish(),
    frequency: z.enum(REPORT_FREQUENCIES),
    timeZone: z.string().max(64).refine(isTimeZone, "Unknown time zone"),
    sendHour: z.number().int().min(0).max(23).default(7),
    recipientUserIds: z.array(z.uuid()).min(1).max(20).describe("Members of the workspace"),
});

export const CampaignListQuery = PageQuery.extend({ q: z.string().max(100).optional() });

export const CampaignStatsQuery = z.object({
    tz: TimeZone,
    from: IsoDate.optional(),
    to: IsoDate.optional(),
    interval: z.enum(INTERVALS).optional(),
    includeBots: z.stringbool().default(false),
});

export const CompareQuery = CampaignStatsQuery.extend({
    ids: z
        .string()
        .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean))
        .pipe(z.array(z.uuid()).min(2).max(5))
        .describe("2 to 5 campaign ids, comma-separated"),
});

/** Export CSV des liens : mêmes filtres que la liste. */
export const LinkExportQuery = ListLinksQuery.omit({ limit: true, cursor: true });
