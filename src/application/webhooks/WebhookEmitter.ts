import { randomUUID } from "node:crypto";
import type { Link } from "../../domain/entities/Link";
import type { WebhookDelivery, WebhookEvent, WebhookPayload } from "../../domain/entities/WebhookDelivery";
import type { WebhookEndpoint } from "../../domain/entities/WebhookEndpoint";
import type { IWebhookEndpointRepository, IWebhookRepository } from "../../domain/repositories";
import type { IJobQueue } from "../../domain/services";
import { linkRef } from "../views";

type Target = { linkId: string | null; endpointId: string | null };

/** Enregistre une livraison par destinataire puis la confie à la file. */
export class WebhookEmitter {
    constructor(
        private readonly webhooks: IWebhookRepository,
        private readonly jobs: IJobQueue,
        private readonly endpoints: Pick<IWebhookEndpointRepository, "subscribed"> | null = null,
    ) {}

    /** Au webhook du lien et aux adresses du workspace abonnées. Rend la livraison du lien. */
    async emit(link: Link, event: WebhookEvent, data: Record<string, unknown>, clickId: string | null = null): Promise<WebhookDelivery | null> {
        const body = { link: linkRef(link), ...data };
        const own = link.hasWebhook ? await this.send({ linkId: link.id, endpointId: null }, event, body, clickId) : null;
        for (const endpoint of (await this.endpoints?.subscribed(link.workspaceId, event)) ?? []) {
            await this.send({ linkId: link.id, endpointId: endpoint.id }, event, body, clickId);
        }
        return own;
    }

    /** Essai du webhook d'un lien : lui seul le reçoit. */
    async testLink(link: Link): Promise<WebhookDelivery | null> {
        if (!link.hasWebhook) return null;
        return this.send({ linkId: link.id, endpointId: null }, "webhook.test", { link: linkRef(link), message: "Hello from Klio" });
    }

    /** Essai d'une adresse de workspace, sans lien. */
    testEndpoint(endpoint: WebhookEndpoint): Promise<WebhookDelivery> {
        return this.send({ linkId: null, endpointId: endpoint.id }, "webhook.test", { message: "Hello from Klio" });
    }

    private async send(target: Target, type: WebhookEvent, data: Record<string, unknown>, clickId: string | null = null): Promise<WebhookDelivery> {
        const id = randomUUID();
        const payload: WebhookPayload = { id, type, createdAt: new Date().toISOString(), data };
        const delivery = await this.webhooks.create({ id, ...target, clickId, event: type, payload });
        await this.jobs.enqueue("webhook.deliver", { deliveryId: id });
        return delivery;
    }
}
