import { randomBytes, randomUUID } from "node:crypto";
import type { Scope } from "../../domain/entities/Account";
import type { SecurityMode } from "../../domain/security/policy";
import { Link, LinkStatus } from "../../domain/entities/Link";
import { BusinessRuleError, ConflictError } from "../../domain/errors";
import type { ILinkFolderRepository, ILinkRepository, IQrPlaceRepository } from "../../domain/repositories";
import type { AuditLog } from "../audit/AuditLog";
import { actorOf, usableFolder } from "./linkHistory";
import { routingUrls, type RoutingConfig } from "../../domain/routing";
import type { IPasswordHasher, IWebhookUrlPolicy } from "../../domain/services";
import { ALIAS_PATTERN, isReservedCode, randomCode } from "../../shared/code";
import { withUtm, type Utm } from "../../shared/url";
import { usablePlace } from "./QrPlaces";
import type { DestinationGuard } from "./DestinationGuard";
import { usableDomain, type DomainChecker } from "./domains";

export type CreateLinkInput = {
    targetUrl: string;
    alias?: string;
    title?: string | null;
    description?: string | null;
    imageUrl?: string | null;
    tags?: string[];
    password?: string | null;
    utm?: Utm;
    routing?: RoutingConfig | null;
    trackConversions?: boolean;
    publicStats?: boolean;
    securityMode?: SecurityMode | null;
    /** Domaine personnalisé vérifié du workspace (ADR-008). */
    domain?: string | null;
    /** Dossier du workspace ; null : non classé. */
    folderId?: string | null;
    /** Lieu où le QR code est posé. */
    qrPlaceId?: string | null;
    expiresAt?: Date | null;
    maxClicks?: number | null;
    webhookUrl?: string | null;
    webhookSecret?: string | null;
};

export type CreateLinkResult = {
    link: Link;
    /** Renvoyé une seule fois, quand Klio a généré le secret du webhook. */
    generatedWebhookSecret: string | null;
};

export function generateWebhookSecret(): string {
    return `whsec_${randomBytes(24).toString("base64")}`;
}

const CODE_LENGTH = 8;
const MAX_CODE_ATTEMPTS = 10;

export class CreateLinkUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly destinations: DestinationGuard,
        private readonly webhookPolicy: IWebhookUrlPolicy,
        private readonly passwords: IPasswordHasher,
        private readonly domains: DomainChecker | null = null,
        private readonly folders: ILinkFolderRepository | null = null,
        private readonly audit: AuditLog | null = null,
        private readonly places: IQrPlaceRepository | null = null,
    ) {}

    async execute(input: CreateLinkInput, scope: Scope, now = new Date()): Promise<CreateLinkResult> {
        if (input.alias !== undefined) {
            if (!ALIAS_PATTERN.test(input.alias)) {
                throw new BusinessRuleError("INVALID_ALIAS", "Alias must match [A-Za-z0-9_-]{3,64}");
            }
            if (isReservedCode(input.alias)) {
                throw new BusinessRuleError("ALIAS_RESERVED", `"${input.alias}" is reserved`);
            }
        }
        if (input.expiresAt && input.expiresAt <= now) {
            throw new BusinessRuleError("EXPIRES_IN_PAST", "expiresAt must be in the future");
        }

        const targetUrl = withUtm(input.targetUrl, input.utm);
        const routing = input.routing ?? null;
        const check = await this.destinations.assertAllowed([targetUrl, ...routingUrls(routing)], scope.workspaceId);

        let webhookSecret: string | null = null;
        let generatedWebhookSecret: string | null = null;
        if (input.webhookUrl) {
            await this.webhookPolicy.assertAllowed(input.webhookUrl);
            webhookSecret = input.webhookSecret ?? null;
            if (!webhookSecret) {
                webhookSecret = generatedWebhookSecret = generateWebhookSecret();
            }
        }

        const base = {
            id: randomUUID(),
            workspaceId: scope.workspaceId,
            targetUrl,
            title: input.title ?? null,
            description: input.description ?? null,
            imageUrl: input.imageUrl ?? null,
            tags: [...new Set(input.tags ?? [])],
            passwordHash: input.password ? await this.passwords.hash(input.password) : null,
            routing,
            trackConversions: input.trackConversions ?? false,
            publicStats: input.publicStats ?? false,
            securityMode: input.securityMode ?? null,
            domainHost: await usableDomain(this.domains, input.domain, scope),
            folderId: await usableFolder(this.folders, input.folderId, scope),
            qrPlaceId: await usablePlace(this.places, input.qrPlaceId, scope),
            expiresAt: input.expiresAt ?? null,
            maxClicks: input.maxClicks ?? null,
            clickCount: 0,
            status: LinkStatus.ACTIVE,
            webhookUrl: input.webhookUrl ?? null,
            webhookSecret,
            blockedReason: null,
            blockedAt: null,
            lastScanAt: check.scannedAt,
            riskScore: check.score,
            createdAt: now,
            updatedAt: now,
        };

        if (input.alias !== undefined) {
            try {
                const link = await this.links.create(new Link({ ...base, code: input.alias }));
                await this.recordCreated(link, scope, now);
                return { link, generatedWebhookSecret };
            } catch (err) {
                if (err instanceof ConflictError) {
                    throw new ConflictError("ALIAS_TAKEN", `Alias "${input.alias}" is already used`);
                }
                throw err;
            }
        }

        // Le code est garanti unique par la contrainte en base : on réessaie en cas de collision.
        for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
            try {
                const link = await this.links.create(new Link({ ...base, code: randomCode(CODE_LENGTH) }));
                await this.recordCreated(link, scope, now);
                return { link, generatedWebhookSecret };
            } catch (err) {
                if (!(err instanceof ConflictError)) throw err;
            }
        }
        throw new Error("Unable to generate a unique code");
    }

    /** Historique du lien (journal d'audit) : création, avec son auteur. */
    private recordCreated(link: Link, scope: Scope, now: Date) {
        return this.audit?.record(
            "link.created",
            { type: "link", id: link.id, workspaceId: link.workspaceId },
            { code: link.code, targetUrl: link.targetUrl, folderId: link.folderId, qrPlaceId: link.qrPlaceId, ...actorOf(scope) },
            now,
        );
    }
}
