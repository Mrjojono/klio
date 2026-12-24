import type { Scope } from "../../domain/entities/Account";
import { DeliveryStatus } from "../../domain/entities/WebhookDelivery";
import { BusinessRuleError, NotFoundError } from "../../domain/errors";
import type { Link } from "../../domain/entities/Link";
import type { ILinkRepository, IWebhookEndpointRepository, IWebhookRepository } from "../../domain/repositories";
import { hostOf } from "../../shared/host";
import type { IJobQueue, IWebhookTransport, IWebhookUrlPolicy } from "../../domain/services";
import { resolveLink } from "../links/resolveLink";
import type { DeliveryTarget, WebhookHealth } from "./WebhookHealth";

export type DeliveryOutcome = "delivered" | "retry" | "failed" | "skipped";

export class DeliverWebhookUseCase {
    constructor(
        private readonly webhooks: IWebhookRepository,
        private readonly links: ILinkRepository,
        private readonly policy: IWebhookUrlPolicy,
        private readonly transport: IWebhookTransport,
        private readonly health: WebhookHealth | null = null,
        private readonly endpoints: Pick<IWebhookEndpointRepository, "findById"> | null = null,
    ) {}

    async execute(input: { deliveryId: string; finalAttempt: boolean }): Promise<DeliveryOutcome> {
        const delivery = await this.webhooks.findById(input.deliveryId);
        if (!delivery || delivery.status === DeliveryStatus.DELIVERED) return "skipped";

        const attempts = delivery.attempts + 1;
        const fail = async (lastError: string, lastStatusCode: number | null = null) => {
            await this.webhooks.recordAttempt(delivery.id, {
                status: DeliveryStatus.FAILED,
                attempts,
                lastStatusCode,
                lastError,
                deliveredAt: null,
            });
            return "failed" as const;
        };

        const target = await this.target(delivery.endpointId, delivery.linkId);
        if (!target) return fail("Webhook no longer configured");

        try {
            await this.policy.assertAllowed(target.url);
        } catch (err) {
            if (!(err instanceof BusinessRuleError)) throw err;
            const outcome = await fail(err.message);
            await this.health?.failed(target, null, err.message);
            return outcome;
        }

        let statusCode: number | null = null;
        let error: string | null = null;
        try {
            ({ statusCode } = await this.transport.send({
                url: target.url,
                secret: target.secret,
                payload: delivery.payload,
            }));
            if (statusCode < 200 || statusCode >= 300) error = `HTTP ${statusCode}`;
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        }

        if (error === null) {
            await this.webhooks.recordAttempt(delivery.id, {
                status: DeliveryStatus.DELIVERED,
                attempts,
                lastStatusCode: statusCode,
                lastError: null,
                deliveredAt: new Date(),
            });
            await this.health?.delivered(target);
            return "delivered";
        }

        if (input.finalAttempt) {
            const outcome = await fail(error, statusCode);
            await this.health?.failed(target, statusCode, error);
            return outcome;
        }

        await this.webhooks.recordAttempt(delivery.id, {
            status: DeliveryStatus.PENDING,
            attempts,
            lastStatusCode: statusCode,
            lastError: error,
            deliveredAt: null,
        });
        return "retry";
    }

    /** Destinataire actuel : adresse du workspace, sinon webhook du lien. */
    private async target(endpointId: string | null, linkId: string | null): Promise<(DeliveryTarget & { url: string; secret: string }) | null> {
        if (endpointId) {
            const e = await this.endpoints?.findById(endpointId);
            if (!e?.enabled) return null;
            return { workspaceId: e.workspaceId, linkId: null, endpointId: e.id, label: hostOf(e.url), url: e.url, secret: e.secret };
        }
        const link: Link | null = linkId ? await this.links.findById(linkId) : null;
        if (!link?.webhookUrl || !link.webhookSecret) return null;
        return { workspaceId: link.workspaceId, linkId: link.id, endpointId: null, label: `/${link.code}`, url: link.webhookUrl, secret: link.webhookSecret };
    }
}

export class RedeliverWebhookUseCase {
    constructor(
        private readonly webhooks: IWebhookRepository,
        private readonly links: ILinkRepository,
        private readonly jobs: IJobQueue,
    ) {}

    async execute(linkRef: string, deliveryId: string, scope: Scope): Promise<void> {
        const link = await resolveLink(this.links, linkRef, scope);
        const delivery = await this.webhooks.findById(deliveryId);
        if (!delivery || delivery.linkId !== link.id) throw new NotFoundError("Delivery");
        await this.webhooks.resetForRedelivery(delivery.id);
        await this.jobs.enqueue("webhook.deliver", { deliveryId: delivery.id });
    }

    /** Relance groupée de la file des échecs du workspace (toutes, ou celles de `ids`). */
    async retryFailed(scope: Scope, ids: string[] | null, limit = 100): Promise<number> {
        const failed = await this.webhooks.failedIds(scope.workspaceId, ids, limit);
        for (const id of failed) {
            await this.webhooks.resetForRedelivery(id);
            await this.jobs.enqueue("webhook.deliver", { deliveryId: id });
        }
        return failed.length;
    }
}
