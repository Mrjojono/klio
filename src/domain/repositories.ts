import type { Anchor } from "./entities/Anchor";
import type { AuditEntry, AuditKind } from "./entities/Audit";
import type { ClickEvent, NetworkType, NewClickEvent } from "./entities/ClickEvent";
import type { Conversion, ConversionType } from "./entities/Conversion";
import type { Link, LinkStatus } from "./entities/Link";
import type {
    AbuseReason,
    AbuseReport,
    AbuseStatus,
    CampaignStats,
    CampaignStatus,
    CampaignTarget,
    PhishingCampaign,
    SecurityActionType,
    SecurityEvent,
    UrlScan,
} from "./entities/Security";
import type { DeliveryStatus, WebhookDelivery } from "./entities/WebhookDelivery";

export type Page<T> = { items: T[]; nextCursor: string | null };
export type PageQuery = { limit: number; cursor?: string };

export type LinkListQuery = PageQuery & {
    status?: LinkStatus;
    tag?: string;
    search?: string;
};

export interface ILinkRepository {
    /** Lève ConflictError("CODE_TAKEN") si le code existe déjà. */
    create(link: Link): Promise<Link>;
    findById(id: string): Promise<Link | null>;
    findByCode(code: string): Promise<Link | null>;
    update(link: Link): Promise<Link>;
    delete(id: string): Promise<void>;
    list(query: LinkListQuery): Promise<Page<Link>>;
    /** Change le statut seulement s'il vaut `from`. Renvoie true si la transition a eu lieu. */
    transitionStatus(id: string, from: LinkStatus, to: LinkStatus): Promise<boolean>;
    findExpiredActive(now: Date, limit: number): Promise<Link[]>;
    /** ACTIVE → BLOCKED avec la raison. Renvoie true si la transition a eu lieu. */
    block(id: string, reason: string, at: Date): Promise<boolean>;
    markScanned(id: string, riskScore: number, at: Date): Promise<void>;
    /** Liens actifs jamais analysés ou analysés avant `before`. */
    findDueForRescan(before: Date, limit: number): Promise<Link[]>;
}

export type CountedClickResult =
    | { accepted: false }
    | { accepted: true; clickCount: number; maxClicks: number | null };

export type ClickListQuery = PageQuery & {
    includeBots: boolean;
    from?: Date;
    to?: Date;
};

/** Résultat d'une géolocalisation d'IP. Les champs réseau dépendent du fournisseur. */
export type GeoData = {
    country: string | null;
    countryCode: string | null;
    city: string | null;
    region?: string | null;
    timezone?: string | null;
    asn?: number | null;
    asOrg?: string | null;
    network?: NetworkType | null;
};

export type ClickWithLinkCode = ClickEvent & { linkCode: string };

export type LeafAssignment = { clickId: string; leafIndex: number; leafHash: string };

export interface IClickRepository {
    /** Enregistre un clic qui ne compte pas dans maxClicks (bots). */
    create(click: NewClickEvent): Promise<ClickEvent>;
    /**
     * Incrémente atomiquement le compteur du lien (si actif, non expiré et sous maxClicks)
     * et enregistre le clic dans la même transaction.
     */
    recordCounted(click: NewClickEvent, now: Date): Promise<CountedClickResult>;
    findById(id: string): Promise<ClickEvent | null>;
    /** Renvoie true si le clic n'était pas encore enrichi (première exécution). */
    markEnriched(id: string, geo: GeoData | null, at: Date, isBot?: boolean): Promise<boolean>;
    list(linkId: string, query: ClickListQuery): Promise<Page<ClickEvent>>;
    findUnenriched(before: Date, limit: number): Promise<ClickEvent[]>;
    findAnchorable(enrichedBefore: Date, limit: number): Promise<ClickWithLinkCode[]>;
    findAnchoredByLink(linkId: string, query: PageQuery): Promise<Page<ClickWithLinkCode>>;
    countByLink(linkId: string): Promise<{ total: number; anchored: number }>;
}

export type NewAnchor = {
    merkleRoot: `0x${string}`;
    leaves: string[];
    fromClickedAt: Date;
    toClickedAt: Date;
};

export type AuditLeafAssignment = { entryId: string; leafIndex: number; leafHash: string };

export interface IAnchorRepository {
    /** Crée le lot et y rattache clics et entrées d'audit, dans une transaction. */
    createBatch(anchor: NewAnchor, clicks: LeafAssignment[], audits: AuditLeafAssignment[]): Promise<Anchor>;
    findByRoot(root: string): Promise<Anchor | null>;
    findById(id: string): Promise<Anchor | null>;
    findByIds(ids: string[]): Promise<Anchor[]>;
    findLeaves(id: string): Promise<string[]>;
    /** Ancres pas encore confirmées sur la chaîne (COMMITTED ou SUBMITTED). */
    findUnconfirmed(limit: number): Promise<Anchor[]>;
    markSubmitted(id: string, data: { chainId: number; contractAddress: string; txHash: string }): Promise<void>;
    markConfirmed(id: string, data: { blockNumber: bigint | null; anchoredAt: Date }): Promise<void>;
    markError(id: string, error: string): Promise<void>;
    list(query: PageQuery): Promise<Page<Anchor>>;
}

export type NewWebhookDelivery = Pick<
    WebhookDelivery,
    "id" | "linkId" | "clickId" | "event" | "payload"
>;

export type WebhookDeliveryStats = {
    total: number;
    delivered: number;
    failed: number;
    pending: number;
    lastDeliveryAt: Date | null;
};

export interface IWebhookRepository {
    create(delivery: NewWebhookDelivery): Promise<WebhookDelivery>;
    findById(id: string): Promise<WebhookDelivery | null>;
    recordAttempt(
        id: string,
        data: Pick<WebhookDelivery, "status" | "attempts" | "lastStatusCode" | "lastError" | "deliveredAt">,
    ): Promise<void>;
    resetForRedelivery(id: string): Promise<void>;
    list(linkId: string, query: PageQuery & { status?: DeliveryStatus }): Promise<Page<WebhookDelivery>>;
    statsByLink(linkId: string): Promise<WebhookDeliveryStats>;
}

export type NewConversion = Omit<Conversion, "createdAt">;

export interface IConversionRepository {
    /** Idempotent sur (linkId, externalId) : renvoie la conversion existante si elle existe. */
    create(conversion: NewConversion): Promise<{ conversion: Conversion; created: boolean }>;
    list(linkId: string, query: PageQuery & { type?: ConversionType }): Promise<Page<Conversion>>;
}

// --- Sécurité ----------------------------------------------------------------------

export type NewUrlScan = Omit<UrlScan, "hasScreenshot" | "createdAt">;

export interface IScanRepository {
    create(scan: NewUrlScan, screenshot: Uint8Array | null): Promise<UrlScan>;
    findLatest(urlHash: string, since: Date): Promise<UrlScan | null>;
    findById(id: string): Promise<UrlScan | null>;
    findScreenshot(id: string): Promise<Uint8Array | null>;
}

export type NewSecurityEvent = Omit<SecurityEvent, "id" | "createdAt">;

export type SecuritySummary = {
    since: Date;
    byAction: Record<SecurityActionType, number>;
    topBlockedHosts: { host: string; count: number }[];
};

export interface ISecurityEventRepository {
    create(event: NewSecurityEvent): Promise<SecurityEvent>;
    list(query: PageQuery & { action?: SecurityActionType; linkId?: string }): Promise<Page<SecurityEvent>>;
    summary(since: Date): Promise<SecuritySummary>;
}

export type NewAbuseReport = {
    linkId: string;
    reason: AbuseReason;
    details: string | null;
    contact: string | null;
    ipHash: string;
};

export interface IAbuseReportRepository {
    /** Un seul signalement par (lien, visiteur) : renvoie l'existant sinon. */
    create(report: NewAbuseReport): Promise<{ report: AbuseReport; created: boolean }>;
    findById(id: string): Promise<AbuseReport | null>;
    countOpen(linkId: string): Promise<number>;
    list(query: PageQuery & { status?: AbuseStatus; linkId?: string }): Promise<Page<AbuseReport>>;
    /** Clôt tous les signalements ouverts du lien. */
    resolveOpenForLink(linkId: string, status: Exclude<AbuseStatus, "OPEN">, resolution: string, at: Date): Promise<number>;
    resolve(id: string, status: Exclude<AbuseStatus, "OPEN">, resolution: string, at: Date): Promise<void>;
}

export type NewCampaign = Omit<PhishingCampaign, "id" | "status" | "createdAt" | "launchedAt" | "endedAt">;
export type NewCampaignTarget = { email: string; firstName: string | null; department: string | null };

export interface ICampaignRepository {
    create(campaign: NewCampaign): Promise<PhishingCampaign>;
    findById(id: string): Promise<PhishingCampaign | null>;
    list(query: PageQuery): Promise<Page<PhishingCampaign>>;
    delete(id: string): Promise<void>;
    /** Change le statut seulement s'il vaut `from`. */
    transition(id: string, from: CampaignStatus, to: CampaignStatus, at: Date): Promise<boolean>;
    /** Ajoute les cibles (doublons d'e-mail ignorés). Renvoie le nombre ajouté. */
    addTargets(campaignId: string, targets: NewCampaignTarget[]): Promise<number>;
    listTargets(campaignId: string, query: PageQuery): Promise<Page<CampaignTarget>>;
    unsentTargetIds(campaignId: string): Promise<string[]>;
    findTarget(id: string): Promise<CampaignTarget | null>;
    findTargetByToken(token: string): Promise<(CampaignTarget & { campaign: PhishingCampaign }) | null>;
    markSent(id: string, at: Date): Promise<void>;
    markSendError(id: string, error: string): Promise<void>;
    recordOpen(id: string, at: Date): Promise<void>;
    recordClick(id: string, at: Date): Promise<void>;
    recordReport(id: string, at: Date): Promise<boolean>;
    stats(campaignId: string): Promise<CampaignStats>;
}

// --- Journal d'audit ---------------------------------------------------------------

export type NewAuditEntry = Omit<AuditEntry, "anchorId" | "leafIndex" | "leafHash" | "createdAt">;

export interface IAuditRepository {
    append(entry: NewAuditEntry): Promise<AuditEntry>;
    findById(id: string): Promise<AuditEntry | null>;
    list(query: PageQuery & { kind?: AuditKind; subjectId?: string }): Promise<Page<AuditEntry>>;
    /** Entrées pas encore ancrées, créées avant `before`, les plus anciennes d'abord. */
    findAnchorable(before: Date, limit: number): Promise<AuditEntry[]>;
}
