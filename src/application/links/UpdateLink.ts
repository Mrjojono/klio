import type { Scope } from "../../domain/entities/Account";
import type { SecurityMode } from "../../domain/security/policy";
import { usableDomain, type DomainChecker } from "./domains";
import { Link, LinkStatus, type LinkPatch } from "../../domain/entities/Link";
import { BusinessRuleError } from "../../domain/errors";
import type { ILinkFolderRepository, ILinkRepository, IQrPlaceRepository } from "../../domain/repositories";
import { actorOf, linkChanges, usableFolder } from "./linkHistory";
import { routingUrls, type RoutingConfig } from "../../domain/routing";
import type { IPasswordHasher } from "../../domain/services";
import type { AuditLog } from "../audit/AuditLog";
import { usablePlace } from "./QrPlaces";
import type { DestinationGuard } from "./DestinationGuard";
import { resolveLink } from "./resolveLink";

/** `undefined` = inchangé, `null` = effacer. */
export type UpdateLinkInput = {
    targetUrl?: string;
    title?: string | null;
    description?: string | null;
    imageUrl?: string | null;
    tags?: string[];
    password?: string | null;
    routing?: RoutingConfig | null;
    trackConversions?: boolean;
    publicStats?: boolean;
    securityMode?: SecurityMode | null;
    /** Domaine personnalisé ; null : retour à l'hôte principal. */
    domain?: string | null;
    /** Dossier du workspace ; null : non classé. */
    folderId?: string | null;
    /** Lieu où le QR code est posé ; null : aucun. */
    qrPlaceId?: string | null;
    expiresAt?: Date | null;
    maxClicks?: number | null;
    status?: LinkStatus;
};

export class UpdateLinkUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly destinations: DestinationGuard,
        private readonly passwords: IPasswordHasher,
        private readonly audit: AuditLog | null = null,
        private readonly domains: DomainChecker | null = null,
        private readonly folders: ILinkFolderRepository | null = null,
        private readonly places: IQrPlaceRepository | null = null,
    ) {}

    async execute(ref: string, input: UpdateLinkInput, scope?: Scope, now = new Date()): Promise<Link> {
        const existing = await resolveLink(this.links, ref, scope);

        const newUrls = [
            ...(input.targetUrl !== undefined ? [input.targetUrl] : []),
            ...(input.routing !== undefined ? routingUrls(input.routing) : []),
        ];
        if (newUrls.length) await this.destinations.assertAllowed(newUrls, existing.workspaceId);

        const patch: LinkPatch = {
            targetUrl: input.targetUrl,
            title: input.title,
            description: input.description,
            imageUrl: input.imageUrl,
            tags: input.tags ? [...new Set(input.tags)] : undefined,
            routing: input.routing,
            trackConversions: input.trackConversions,
            publicStats: input.publicStats,
            securityMode: input.securityMode,
            expiresAt: input.expiresAt,
            maxClicks: input.maxClicks,
            status: input.status ?? this.autoReactivation(existing, input),
        };
        if (input.domain !== undefined) {
            // `with` ignore les undefined : null (hôte principal) passe par la valeur explicite.
            patch.domainHost = await usableDomain(this.domains, input.domain, { workspaceId: existing.workspaceId });
        }
        if (input.folderId !== undefined) {
            patch.folderId = await usableFolder(this.folders, input.folderId, { workspaceId: existing.workspaceId });
        }
        if (input.qrPlaceId !== undefined) {
            patch.qrPlaceId = await usablePlace(this.places, input.qrPlaceId, { workspaceId: existing.workspaceId });
        }
        if (input.password !== undefined) {
            patch.passwordHash = input.password === null ? null : await this.passwords.hash(input.password);
        }

        // Déblocage manuel : on efface la raison. Blocage manuel : raison « manual ».
        if (patch.status === LinkStatus.BLOCKED && existing.status !== LinkStatus.BLOCKED) {
            patch.blockedReason = "manual";
            patch.blockedAt = now;
        } else if (patch.status && patch.status !== LinkStatus.BLOCKED && existing.status === LinkStatus.BLOCKED) {
            patch.blockedReason = null;
            patch.blockedAt = null;
        }

        const updated = existing.with(patch);

        if (updated.status === LinkStatus.ACTIVE) {
            if (updated.isExpiredAt(now)) {
                throw new BusinessRuleError(
                    "EXPIRES_IN_PAST",
                    "An active link needs expiresAt in the future (or null)",
                );
            }
            if (updated.maxClicks != null && updated.clickCount >= updated.maxClicks) {
                throw new BusinessRuleError(
                    "MAX_CLICKS_REACHED",
                    `Link already has ${updated.clickCount} clicks: raise maxClicks or set it to null`,
                );
            }
        }

        const saved = await this.links.update(existing, patch);
        // L'historique décrit ce que cette modification a changé, pas un changement concurrent.
        const changes = linkChanges(existing, updated);
        if (Object.keys(changes).length) {
            await this.audit?.record(
                "link.updated",
                { type: "link", id: saved.id, workspaceId: saved.workspaceId },
                { code: saved.code, changes, ...actorOf(scope) },
                now,
            );
        }
        if (input.securityMode !== undefined && existing.securityMode !== updated.securityMode) {
            await this.audit?.record("policy.changed", { type: "link", id: saved.id, workspaceId: saved.workspaceId }, {
                code: saved.code,
                from: existing.securityMode ?? "inherit",
                to: updated.securityMode ?? "inherit",
            }, now);
        }
        if (existing.status !== LinkStatus.BLOCKED && updated.status === LinkStatus.BLOCKED) {
            await this.audit?.record("link.blocked", { type: "link", id: saved.id, workspaceId: saved.workspaceId }, {
                reason: "manual",
                code: saved.code,
                targetUrl: saved.targetUrl,
            }, now);
        } else if (existing.status === LinkStatus.BLOCKED && updated.status !== LinkStatus.BLOCKED) {
            await this.audit?.record("link.unblocked", { type: "link", id: saved.id, workspaceId: saved.workspaceId }, {
                previousReason: existing.blockedReason,
                code: saved.code,
                targetUrl: saved.targetUrl,
                status: updated.status,
            }, now);
        }
        return saved;
    }

    /**
     * Un lien expiré dont on repousse l'expiration, ou désactivé par maxClicks dont on
     * relève la limite, redevient actif sans avoir à repasser le statut à la main.
     */
    private autoReactivation(link: Link, input: UpdateLinkInput): LinkStatus | undefined {
        if (link.status === LinkStatus.EXPIRED && input.expiresAt !== undefined) {
            return LinkStatus.ACTIVE;
        }
        const disabledByMax =
            link.status === LinkStatus.DISABLED &&
            link.maxClicks != null &&
            link.clickCount >= link.maxClicks;
        if (disabledByMax && input.maxClicks !== undefined) return LinkStatus.ACTIVE;
        return undefined;
    }
}
