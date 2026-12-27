import type { CityRisk, GuessedPositions } from "./geo";
import type { QrPlace, QrPlaceInput, QrPlaceWithCounts, SourceAccuracy } from "./entities/QrPlace";
import type { ReportSchedule } from "./reports";
import type { WebhookEndpoint } from "./entities/WebhookEndpoint";
import type { WebhookAlertSettings, WebhookOutage } from "./webhookAlerts";
import type { CustomDomain } from "./entities/Domain";
import type { SecurityPolicy } from "./security/policy";
import type { ClickAlertSettings, ClickSpike, ClickSpikeView, SpikeCandidate } from "./clickSpikes";
import type { ApiKey, Invitation, MemberView, Membership, User, Workspace, WorkspaceRole, WorkspaceWithRole } from "./entities/Account";
import type { Anchor } from "./entities/Anchor";
import type { AuditEntry, AuditKind } from "./entities/Audit";
import type { ClickEvent, NetworkType, NewClickEvent } from "./entities/ClickEvent";
import type { Conversion, ConversionType } from "./entities/Conversion";
import type { Link, LinkPatch, LinkStatus } from "./entities/Link";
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
import type { DeliveryStatus, WebhookDelivery, WebhookEvent } from "./entities/WebhookDelivery";
import type { DetectionRules, WorkspaceDetection } from "./security/rules";
import type { LinkFolder, MarketingCampaign, WithLinkCount } from "./entities/LinkGroups";

/** Portée d'une liste : un workspace, plus les données de plateforme pour le super-admin. */
export type WorkspaceFilter = { workspaceId: string; includePlatform?: boolean };

export type Page<T> = { items: T[]; nextCursor: string | null };
export type PageQuery = { limit: number; cursor?: string };

export type LinkListQuery = PageQuery & {
    workspaceId: string;
    status?: LinkStatus;
    tag?: string;
    search?: string;
    /** Identifiant de dossier, ou « none » : liens non classés. */
    folderId?: string;
    campaignId?: string;
    qrPlaceId?: string;
    codes?: string[];
};

export interface ILinkRepository {
    /** Lève ConflictError("CODE_TAKEN") si le code existe déjà. */
    create(link: Link): Promise<Link>;
    findById(id: string): Promise<Link | null>;
    findByCode(code: string): Promise<Link | null>;
    /**
     * N'écrit que les champs du patch (undefined : inchangé), pour ne pas écraser un
     * changement concurrent. Un changement de statut n'a lieu que si le lien est encore dans
     * l'état lu (`link.status`), sinon ConflictError("LINK_CHANGED").
     */
    update(link: Link, patch: LinkPatch): Promise<Link>;
    delete(id: string): Promise<void>;
    list(query: LinkListQuery): Promise<Page<Link>>;
    /** Le lien est-il dans ce dossier et cette campagne ? */
    isInGroups(id: string, groups: { folderId?: string; campaignId?: string; qrPlaceId?: string }): Promise<boolean>;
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
    /** Arrondies à 0,1° par le fournisseur (`coordinates()`). */
    latitude?: number | null;
    longitude?: number | null;
    cityRisk?: CityRisk | null;
    geoGuesses?: GuessedPositions | null;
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
    /** Clics d'une période, les plus anciens d'abord, ancrés ou non (rapport de preuves). */
    findByLinkBetween(linkId: string, period: { from: Date; to: Date }, limit: number): Promise<ClickEvent[]>;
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
> & { endpointId?: string | null };

export type WebhookDeliveryStats = {
    total: number;
    delivered: number;
    failed: number;
    pending: number;
    lastDeliveryAt: Date | null;
};

export type NewWebhookEndpoint = Pick<WebhookEndpoint, "workspaceId" | "url" | "secret" | "events" | "enabled">;

export interface IWebhookEndpointRepository {
    list(workspaceId: string): Promise<WebhookEndpoint[]>;
    findById(id: string): Promise<WebhookEndpoint | null>;
    /** Adresses actives du workspace abonnées à cet événement. */
    subscribed(workspaceId: string, event: WebhookEvent): Promise<WebhookEndpoint[]>;
    create(input: NewWebhookEndpoint): Promise<WebhookEndpoint>;
    update(id: string, input: Partial<Pick<WebhookEndpoint, "url" | "events" | "enabled">>): Promise<WebhookEndpoint>;
    delete(id: string): Promise<void>;
}

export type WorkspaceDelivery = WebhookDelivery & { linkCode: string | null; endpointHost: string | null };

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
    /** Livraisons de tous les liens d'un workspace (file des échecs : status FAILED). */
    listByWorkspace(
        workspaceId: string,
        query: PageQuery & { status?: DeliveryStatus },
    ): Promise<Page<WorkspaceDelivery>>;
    reliability(workspaceId: string, since: Date): Promise<WebhookReliability>;
    /** Identifiants des livraisons FAILED du workspace (toutes, ou parmi `ids`), au plus `limit`. */
    failedIds(workspaceId: string, ids: string[] | null, limit: number): Promise<string[]>;
}

export type WebhookReliability = {
    since: Date;
    total: number;
    delivered: number;
    failed: number;
    pending: number;
    /** Livrées / (livrées + échouées), null sans livraison terminée. */
    successRate: number | null;
    /** Tentatives moyennes d'une livraison réussie. */
    avgAttempts: number | null;
    lastFailureAt: Date | null;
    failingLinks: { linkId: string; code: string; failed: number }[];
};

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
    list(query: PageQuery & WorkspaceFilter & { action?: SecurityActionType; linkId?: string }): Promise<Page<SecurityEvent>>;
    summary(since: Date, scope: WorkspaceFilter): Promise<SecuritySummary>;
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
    list(query: PageQuery & { status?: AbuseStatus; linkId?: string; workspaceId: string }): Promise<Page<AbuseReport>>;
    /** Clôt tous les signalements ouverts du lien. */
    resolveOpenForLink(linkId: string, status: Exclude<AbuseStatus, "OPEN">, resolution: string, at: Date): Promise<number>;
    resolve(id: string, status: Exclude<AbuseStatus, "OPEN">, resolution: string, at: Date): Promise<void>;
}

export type NewCampaign = Omit<PhishingCampaign, "id" | "status" | "createdAt" | "launchedAt" | "endedAt">;
export type NewCampaignTarget = { email: string; firstName: string | null; department: string | null };

export interface ICampaignRepository {
    create(campaign: NewCampaign): Promise<PhishingCampaign>;
    findById(id: string): Promise<PhishingCampaign | null>;
    list(query: PageQuery & { workspaceId: string }): Promise<Page<PhishingCampaign>>;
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
    /** includePlatform : ajoute les entrées sans workspace (super-admin). */
    list(query: PageQuery & { kind?: AuditKind; subjectId?: string; workspaceId: string; includePlatform?: boolean }): Promise<Page<AuditEntry>>;
    /** Entrées pas encore ancrées, créées avant `before`, les plus anciennes d'abord. */
    findAnchorable(before: Date, limit: number): Promise<AuditEntry[]>;
}

// --- Domaines personnalisés (ADR-008) ------------------------------------------------

export type NewCustomDomain = Pick<CustomDomain, "id" | "workspaceId" | "hostname" | "verificationToken" | "rootRedirectUrl">;

export interface ICustomDomainRepository {
    /** Lève ConflictError("DOMAIN_TAKEN") si le nom est déjà enregistré. */
    create(domain: NewCustomDomain): Promise<CustomDomain>;
    findById(id: string): Promise<CustomDomain | null>;
    findByHostname(hostname: string): Promise<CustomDomain | null>;
    listByWorkspace(workspaceId: string): Promise<CustomDomain[]>;
    listVerified(): Promise<Pick<CustomDomain, "hostname" | "workspaceId" | "rootRedirectUrl">[]>;
    /** Domaines jamais vérifiés depuis `before` (les vérifiés comme les autres). */
    findDueForCheck(before: Date, limit: number): Promise<CustomDomain[]>;
    recordCheck(id: string, result: { verifiedAt: Date | null; lastError: string | null; checkedAt: Date }): Promise<CustomDomain>;
    recordHosting(id: string, state: { hostingStatus: string | null; hostingError: string | null }): Promise<CustomDomain>;
    update(id: string, patch: { rootRedirectUrl?: string | null }): Promise<CustomDomain>;
    delete(id: string): Promise<void>;
    countLinks(hostname: string): Promise<number>;
}

// --- Politiques de sécurité (ADR-007) -------------------------------------------------

export type StoredSecurityPolicy = SecurityPolicy & { updatedAt: Date; updatedByUserId: string | null };

export type SpikeOrigins = Pick<ClickSpike, "topCountry" | "topReferer" | "topNetwork">;
export type NewClickSpike = Omit<ClickSpike, "id" | "endedAt" | "reviewedAt" | "reviewedByUserId">;

export type ClickSpikeQuery = PageQuery & {
    workspaceId: string;
    status?: "open" | "reviewed";
    linkId?: string;
    folderId?: string;
    campaignId?: string;
    /** Pics actifs à un moment de la période. */
    from?: Date;
    to?: Date;
};

export interface IClickSpikeRepository {
    /** Liens au-dessus du minimum de leur workspace entre `from` et `to` (alertes actives seulement). */
    candidates(from: Date, to: Date): Promise<SpikeCandidate[]>;
    activeFor(linkIds: string[]): Promise<ClickSpike[]>;
    origins(linkId: string, from: Date, to: Date): Promise<SpikeOrigins>;
    /** Null si un pic est déjà ouvert pour ce lien. */
    open(spike: NewClickSpike): Promise<ClickSpike | null>;
    extend(id: string, window: { clicks: number; botClicks: number }, at: Date): Promise<void>;
    /** Referme les pics non revus depuis `before`. */
    closeQuiet(before: Date): Promise<number>;
    list(query: ClickSpikeQuery): Promise<Page<ClickSpikeView>>;
    review(id: string, workspaceId: string, userId: string | null, at: Date): Promise<ClickSpikeView | null>;
    settings(workspaceId: string): Promise<ClickAlertSettings>;
    saveSettings(workspaceId: string, input: ClickAlertSettings): Promise<ClickAlertSettings>;
}

export interface ISecurityPolicyRepository {
    find(workspaceId: string): Promise<StoredSecurityPolicy | null>;
    save(workspaceId: string, policy: SecurityPolicy, userId: string | null): Promise<StoredSecurityPolicy>;
}

// --- Dossiers et campagnes marketing --------------------------------------------------

export interface ILinkFolderRepository {
    list(workspaceId: string): Promise<WithLinkCount<LinkFolder>[]>;
    findById(id: string): Promise<LinkFolder | null>;
    /** Lève ConflictError("FOLDER_NAME_TAKEN") si le nom existe déjà dans le workspace. */
    create(workspaceId: string, name: string): Promise<LinkFolder>;
    rename(id: string, name: string): Promise<LinkFolder>;
    /** Les liens du dossier deviennent non classés. */
    delete(id: string): Promise<void>;
}

export interface IQrPlaceRepository {
    list(query: PageQuery & { workspaceId: string; search?: string; ids?: string[] }): Promise<Page<QrPlaceWithCounts>>;
    findById(id: string): Promise<QrPlace | null>;
    /** Lève ConflictError("PLACE_NAME_TAKEN") si le nom existe déjà dans le workspace. */
    create(workspaceId: string, input: QrPlaceInput): Promise<QrPlace>;
    update(id: string, input: Partial<QrPlaceInput>): Promise<QrPlace>;
    /** Les liens du lieu sont gardés. */
    delete(id: string): Promise<void>;
    /** Écart entre chaque base IP et le lieu réel, sur les clics humains du workspace. */
    accuracy(workspaceId: string, range: { from: Date; to: Date }): Promise<SourceAccuracy[]>;
}

export type MarketingCampaignInput = Pick<MarketingCampaign, "name" | "description" | "startsAt" | "endsAt">;

export interface IMarketingCampaignRepository {
    list(query: PageQuery & { workspaceId: string; search?: string }): Promise<Page<WithLinkCount<MarketingCampaign>>>;
    findById(id: string): Promise<WithLinkCount<MarketingCampaign> | null>;
    /** Lève ConflictError("CAMPAIGN_NAME_TAKEN") si le nom existe déjà dans le workspace. */
    create(workspaceId: string, input: MarketingCampaignInput): Promise<MarketingCampaign>;
    update(id: string, input: Partial<MarketingCampaignInput>): Promise<MarketingCampaign>;
    delete(id: string): Promise<void>;
    addLinks(campaignId: string, linkIds: string[]): Promise<void>;
    removeLinks(campaignId: string, linkIds: string[]): Promise<void>;
    /** Campagnes d'un lien (fiche du lien). */
    forLink(linkId: string): Promise<MarketingCampaign[]>;
}

// --- Alertes de webhooks en panne (ADR-019) ------------------------------------------

export type NewWebhookOutage = Omit<WebhookOutage, "id">;
export type OpenWebhookOutage = WebhookOutage & { code: string | null; endpointHost: string | null };
/** Ce qui a échoué : le webhook d'un lien, ou une adresse du workspace. */
export type WebhookTargetRef = { linkId: string | null; endpointId: string | null };

export interface IWebhookAlertRepository {
    settings(workspaceId: string): Promise<WebhookAlertSettings>;
    saveSettings(workspaceId: string, input: WebhookAlertSettings): Promise<WebhookAlertSettings>;
    failuresSinceLastDelivery(target: WebhookTargetRef): Promise<number>;
    /** Null si une panne est déjà ouverte pour cette cible. */
    open(input: NewWebhookOutage): Promise<WebhookOutage | null>;
    /** Met à jour la panne ouverte ; faux s'il n'y en a pas. */
    extend(target: WebhookTargetRef, state: Pick<WebhookOutage, "failedCount" | "lastStatusCode" | "lastError">): Promise<boolean>;
    close(target: WebhookTargetRef, at: Date): Promise<void>;
    listOpen(workspaceId: string, limit: number): Promise<OpenWebhookOutage[]>;
}

// --- Rapports planifiés (ADR-018) ----------------------------------------------------

export type NewReportSchedule = Omit<ReportSchedule, "id" | "createdAt" | "lastSentAt" | "lastError">;

export interface IReportScheduleRepository {
    list(workspaceId: string): Promise<ReportSchedule[]>;
    create(input: NewReportSchedule): Promise<ReportSchedule>;
    /** Null si l'envoi n'existe pas dans ce workspace. */
    delete(id: string, workspaceId: string): Promise<ReportSchedule | null>;
    due(now: Date, limit: number): Promise<ReportSchedule[]>;
    /** Réserve l'échéance ; faux si un autre processus l'a prise. */
    claim(id: string, expected: Date, next: Date): Promise<boolean>;
    markResult(id: string, sentAt: Date | null, error: string | null): Promise<void>;
}

// --- Règles de détection (ADR-010) ---------------------------------------------------

/** Ligne brute : validée par l'application (une ligne abîmée ne doit pas passer inaperçue). */
export type StoredDetectionRow = {
    brands: unknown;
    phishingWords: string[];
    riskySuffixes: string[];
    shorteners: string[];
    hostingNetworks: string[];
    mobileNetworks: string[];
    passwordWords: string[];
    confusables: unknown;
    scores: unknown;
    limits: unknown;
    updatedAt: Date;
    updatedByUserId: string | null;
};

export interface IDetectionRulesRepository {
    platform(): Promise<StoredDetectionRow | null>;
    workspace(workspaceId: string): Promise<StoredDetectionRow | null>;
    savePlatform(rules: DetectionRules, userId: string | null): Promise<void>;
    saveWorkspace(workspaceId: string, rules: WorkspaceDetection, userId: string | null): Promise<void>;
}

// --- Comptes et workspaces (ADR-005) -------------------------------------------------

export type NewUser = Pick<User, "email" | "name" | "passwordHash" | "superAdmin">;
export type NewApiKey = Omit<ApiKey, "id" | "createdAt" | "lastUsedAt" | "revokedAt">;
export type NewInvitation = Omit<Invitation, "id" | "createdAt" | "acceptedAt">;

export interface IAccountRepository {
    countUsers(): Promise<number>;
    findUserById(id: string): Promise<User | null>;
    findUserByEmail(email: string): Promise<User | null>;
    /** Lève ConflictError("EMAIL_TAKEN") si l'e-mail existe déjà. */
    createUser(user: NewUser): Promise<User>;
    updatePassword(userId: string, passwordHash: string): Promise<User>;
    touchLogin(userId: string, at: Date): Promise<void>;

    revokeSession(tokenHash: string, expiresAt: Date): Promise<void>;
    isSessionRevoked(tokenHash: string): Promise<boolean>;
    createPasswordReset(userId: string, tokenHash: string, expiresAt: Date): Promise<void>;
    /** Marque le jeton utilisé et rend son utilisateur ; null s'il est inconnu, expiré ou déjà utilisé. */
    /** Compte d'un lien de réinitialisation encore valable, sans l'utiliser. */
    findPasswordResetUser(tokenHash: string, at: Date): Promise<User | null>;
    consumePasswordReset(tokenHash: string, at: Date): Promise<string | null>;

    findWorkspace(idOrSlug: string): Promise<Workspace | null>;
    /** Crée le workspace et son premier owner dans une transaction. Slug unique dérivé du nom. */
    createWorkspace(name: string, ownerUserId: string | null): Promise<Workspace>;
    renameWorkspace(id: string, name: string): Promise<Workspace>;
    deleteWorkspace(id: string): Promise<void>;
    listWorkspaces(query: PageQuery): Promise<Page<Workspace>>;
    workspacesOf(userId: string): Promise<WorkspaceWithRole[]>;

    findMembership(userId: string, workspaceId: string): Promise<Membership | null>;
    listMembers(workspaceId: string): Promise<MemberView[]>;
    /** Ajoute ou met à jour le rôle. */
    upsertMembership(userId: string, workspaceId: string, role: WorkspaceRole): Promise<Membership>;
    removeMembership(userId: string, workspaceId: string): Promise<void>;
    countOwners(workspaceId: string): Promise<number>;

    createApiKey(key: NewApiKey): Promise<ApiKey>;
    findApiKeyByHash(keyHash: string): Promise<ApiKey | null>;
    listApiKeys(workspaceId: string): Promise<ApiKey[]>;
    /** Renvoie false si la clé n'existe pas dans ce workspace ou est déjà révoquée. */
    revokeApiKey(id: string, workspaceId: string, at: Date): Promise<boolean>;
    touchApiKey(id: string, at: Date): Promise<void>;

    createInvitation(invitation: NewInvitation): Promise<Invitation>;
    findInvitationByHash(tokenHash: string): Promise<Invitation | null>;
    listInvitations(workspaceId: string): Promise<Invitation[]>;
    findInvitation(id: string, workspaceId: string): Promise<Invitation | null>;
    /** Nouveau jeton et nouvelle échéance ; null si l'invitation est absente ou déjà acceptée. */
    renewInvitation(id: string, workspaceId: string, patch: Pick<Invitation, "tokenHash" | "expiresAt">): Promise<Invitation | null>;
    deleteInvitation(id: string, workspaceId: string): Promise<boolean>;
    /** Marque acceptée seulement si elle ne l'était pas. */
    acceptInvitation(id: string, at: Date): Promise<boolean>;
}
