import { z } from "zod";
import { ConversionType } from "../../domain/entities/Conversion";
import { LinkStatus } from "../../domain/entities/Link";
import { DeliveryStatus } from "../../domain/entities/WebhookDelivery";
import { DEVICE_TYPES } from "../../domain/routing";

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
    .describe("Routage : règles pays/appareil/OS (première qui correspond) puis variantes A/B pondérées");

const Tags = z.array(z.string().trim().min(1).max(50)).max(20);
const Text = (max: number) => z.string().trim().min(1).max(max);

export const CreateLinkBody = z.object({
    targetUrl: HttpUrl,
    alias: z.string().optional().describe("Code personnalisé, 3 à 64 caractères [A-Za-z0-9_-]"),
    title: Text(200).optional().describe("Titre de l'aperçu (Open Graph) montré aux réseaux sociaux"),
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
    expiresAt: IsoDate.optional(),
    maxClicks: z.number().int().positive().optional(),
    webhookUrl: HttpUrl.optional(),
    webhookSecret: z.string().min(16).max(200).optional().describe("Généré automatiquement si absent"),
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
        expiresAt: IsoDate.nullable().optional(),
        maxClicks: z.number().int().positive().nullable().optional(),
        status: z.enum(LinkStatus).optional(),
    })
    .describe("Champ absent : inchangé. Champ à null : effacé.");

export const LinkParams = z.object({ ref: z.string().min(1).max(64).describe("id (UUID) ou code court") });

const Limit = (max: number, dflt: number) => z.coerce.number().int().min(1).max(max).default(dflt);

export const ListLinksQuery = z.object({
    limit: Limit(100, 50),
    cursor: z.string().optional(),
    status: z.enum(LinkStatus).optional(),
    tag: z.string().optional(),
    q: z.string().max(200).optional(),
});

export const StatsQuery = z.object({
    from: IsoDate.optional(),
    to: IsoDate.optional(),
    interval: z.enum(["hour", "day"]).optional(),
    includeBots: z.stringbool().default(false),
    limit: Limit(50, 10),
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

export const ConversionBody = z.object({
    clickId: z.uuid().describe("Valeur du paramètre klio_id reçu sur la page de destination"),
    type: z.enum(ConversionType),
    name: Text(100).optional(),
    amount: z.number().int().min(0).optional().describe("En unités mineures (centimes)"),
    currency: z.string().length(3).optional(),
    externalId: Text(200).optional().describe("Identifiant côté client : rend l'appel idempotent"),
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

export const EventsQuery = z.object({ link: z.string().optional().describe("id ou code : filtre sur un lien") });

// --- Sécurité ----------------------------------------------------------------------

export const CheckBody = z.object({
    url: HttpUrl,
    screenshot: z.boolean().default(true).describe("Capture d'écran (nécessite SCREENSHOT_URL)"),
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
    action: z.enum(["ALLOWED", "WARNED", "BYPASSED", "BLOCKED"]).optional(),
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
    trainingUrl: HttpUrl.optional().describe("Page de formation externe ; sinon page intégrée"),
    anonymized: z.boolean().default(true).describe("Résultats agrégés uniquement (recommandé)"),
    authorizedBy: Text(200).describe("Qui a autorisé l'exercice (direction, RSSI)"),
    employeesInformedAt: IsoDate.describe("Date à laquelle les employés ont été informés des exercices"),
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
    kind: z
        .enum([
            "scan.completed",
            "security.decision",
            "link.blocked",
            "link.unblocked",
            "abuse.reported",
            "abuse.resolved",
            "campaign.launched",
            "campaign.ended",
            "registry.alert",
        ])
        .optional(),
    subjectId: z.string().max(200).optional().describe("id du lien, de l'analyse, du signalement…"),
});
