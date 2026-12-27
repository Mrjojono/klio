import type { UnavailableReason } from "../errors";
import type { RoutingConfig } from "../routing";
import type { SecurityMode } from "../security/policy";

export enum LinkStatus {
    ACTIVE = "ACTIVE",
    EXPIRED = "EXPIRED",
    DISABLED = "DISABLED",
    /** Bloqué pour raison de sécurité. */
    BLOCKED = "BLOCKED",
}

export type LinkProps = {
    id: string;
    /** Workspace propriétaire (ADR-005). Ne change jamais. */
    workspaceId: string;
    code: string;
    targetUrl: string;
    title: string | null;
    description: string | null;
    imageUrl: string | null;
    tags: string[];
    passwordHash: string | null;
    routing: RoutingConfig | null;
    trackConversions: boolean;
    publicStats: boolean;
    /** Surcharge du mode de sécurité du workspace ; null : celui du workspace (ADR-007). */
    securityMode: SecurityMode | null;
    /** Domaine personnalisé vérifié (ADR-008) ; null : hôte principal de Klio. */
    domainHost: string | null;
    /** Dossier de classement ; null : non classé. */
    folderId: string | null;
    /** Lieu où le QR code est posé ; null : aucun. */
    qrPlaceId: string | null;
    expiresAt: Date | null;
    maxClicks: number | null;
    clickCount: number;
    status: LinkStatus;
    webhookUrl: string | null;
    webhookSecret: string | null;
    blockedReason: string | null;
    blockedAt: Date | null;
    lastScanAt: Date | null;
    riskScore: number | null;
    createdAt: Date;
    updatedAt: Date;
};

/** Champs modifiables après création (le code et le compteur ne le sont pas). */
export type LinkPatch = Partial<
    Omit<LinkProps, "id" | "workspaceId" | "code" | "clickCount" | "lastScanAt" | "riskScore" | "createdAt" | "updatedAt">
>;

export class Link {
    readonly id: string;
    readonly workspaceId: string;
    readonly code: string;
    readonly targetUrl: string;
    readonly title: string | null;
    readonly description: string | null;
    readonly imageUrl: string | null;
    readonly tags: string[];
    readonly passwordHash: string | null;
    readonly routing: RoutingConfig | null;
    readonly trackConversions: boolean;
    readonly publicStats: boolean;
    readonly securityMode: SecurityMode | null;
    readonly domainHost: string | null;
    readonly folderId: string | null;
    readonly qrPlaceId: string | null;
    readonly expiresAt: Date | null;
    readonly maxClicks: number | null;
    readonly clickCount: number;
    readonly status: LinkStatus;
    readonly webhookUrl: string | null;
    readonly webhookSecret: string | null;
    readonly blockedReason: string | null;
    readonly blockedAt: Date | null;
    readonly lastScanAt: Date | null;
    readonly riskScore: number | null;
    readonly createdAt: Date;
    readonly updatedAt: Date;

    constructor(props: LinkProps) {
        this.id = props.id;
        this.workspaceId = props.workspaceId;
        this.code = props.code;
        this.targetUrl = props.targetUrl;
        this.title = props.title;
        this.description = props.description;
        this.imageUrl = props.imageUrl;
        this.tags = props.tags;
        this.passwordHash = props.passwordHash;
        this.routing = props.routing;
        this.trackConversions = props.trackConversions;
        this.publicStats = props.publicStats;
        this.securityMode = props.securityMode;
        this.domainHost = props.domainHost;
        this.folderId = props.folderId;
        this.qrPlaceId = props.qrPlaceId;
        this.expiresAt = props.expiresAt;
        this.maxClicks = props.maxClicks;
        this.clickCount = props.clickCount;
        this.status = props.status;
        this.webhookUrl = props.webhookUrl;
        this.webhookSecret = props.webhookSecret;
        this.blockedReason = props.blockedReason;
        this.blockedAt = props.blockedAt;
        this.lastScanAt = props.lastScanAt;
        this.riskScore = props.riskScore;
        this.createdAt = props.createdAt;
        this.updatedAt = props.updatedAt;
    }

    toProps(): LinkProps {
        return { ...this };
    }

    /**
     * Applique un patch. Une clé absente (ou `undefined`) garde la valeur actuelle,
     * une clé à `null` efface la valeur.
     */
    with(patch: LinkPatch): Link {
        const defined = Object.fromEntries(
            Object.entries(patch).filter(([, v]) => v !== undefined),
        ) as LinkPatch;
        return new Link({ ...this.toProps(), ...defined });
    }

    get hasWebhook(): boolean {
        return Boolean(this.webhookUrl && this.webhookSecret);
    }

    get hasPreview(): boolean {
        return Boolean(this.title || this.description || this.imageUrl);
    }

    get clicksRemaining(): number | null {
        return this.maxClicks == null ? null : Math.max(this.maxClicks - this.clickCount, 0);
    }

    isExpiredAt(now: Date): boolean {
        return this.expiresAt != null && this.expiresAt <= now;
    }

    /** Raison pour laquelle le lien ne redirige pas, ou null s'il est utilisable. */
    unavailableReason(now: Date): UnavailableReason | null {
        if (this.status === LinkStatus.BLOCKED) return "blocked";
        if (this.status === LinkStatus.EXPIRED) return "expired";
        if (this.status === LinkStatus.DISABLED) {
            return this.maxClicks != null && this.clickCount >= this.maxClicks
                ? "max_clicks"
                : "disabled";
        }
        if (this.isExpiredAt(now)) return "expired";
        if (this.maxClicks != null && this.clickCount >= this.maxClicks) return "max_clicks";
        return null;
    }
}
