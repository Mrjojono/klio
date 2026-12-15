import { LinkStatus, type Link } from "../../domain/entities/Link";
import type { ILinkRepository } from "../../domain/repositories";
import type { AuditLog } from "../audit/AuditLog";
import type { SecurityAlerts } from "../security/SecurityAlerts";
import type { WebhookEmitter } from "../webhooks/WebhookEmitter";

/** Transitions de statut automatiques, avec l'événement webhook correspondant (émis une seule fois). */
export class LinkLifecycle {
    constructor(
        private readonly links: ILinkRepository,
        private readonly webhooks: WebhookEmitter,
        private readonly alerts?: SecurityAlerts,
        private readonly audit?: AuditLog,
    ) {}

    /** Blocage de sécurité (destination dangereuse, signalements). Idempotent. */
    async block(link: Link, reason: string, details: Record<string, unknown> = {}, now = new Date()): Promise<boolean> {
        if (!(await this.links.block(link.id, reason, now))) return false;
        const data = { reason, code: link.code, targetUrl: link.targetUrl, ...details };
        await this.audit?.record("link.blocked", { type: "link", id: link.id, workspaceId: link.workspaceId }, data, now);
        await this.webhooks.emit(link, "link.blocked", data);
        await this.alerts?.emit("link.blocked", { linkId: link.id, ...data });
        return true;
    }

    async expire(link: Link): Promise<void> {
        if (await this.links.transitionStatus(link.id, LinkStatus.ACTIVE, LinkStatus.EXPIRED)) {
            await this.webhooks.emit(link, "link.expired", {
                reason: "expired",
                expiresAt: link.expiresAt?.toISOString() ?? null,
            });
        }
    }

    async disableForMaxClicks(link: Link, clickCount: number): Promise<void> {
        if (await this.links.transitionStatus(link.id, LinkStatus.ACTIVE, LinkStatus.DISABLED)) {
            await this.webhooks.emit(link, "link.disabled", {
                reason: "max_clicks",
                maxClicks: link.maxClicks,
                clickCount,
            });
        }
    }
}
