import { randomUUID } from "node:crypto";
import type { Link } from "../../domain/entities/Link";
import type { WebhookDelivery, WebhookEvent, WebhookPayload } from "../../domain/entities/WebhookDelivery";
import type { IWebhookRepository } from "../../domain/repositories";
import type { IJobQueue } from "../../domain/services";
import { linkRef } from "../views";

/** Enregistre une livraison puis la confie à la file : une seule ligne par événement. */
export class WebhookEmitter {
    constructor(
        private readonly webhooks: IWebhookRepository,
        private readonly jobs: IJobQueue,
    ) {}

    async emit(
        link: Link,
        event: WebhookEvent,
        data: Record<string, unknown>,
        clickId: string | null = null,
    ): Promise<WebhookDelivery | null> {
        if (!link.hasWebhook) return null;

        const id = randomUUID();
        const payload: WebhookPayload = {
            id,
            type: event,
            createdAt: new Date().toISOString(),
            data: { link: linkRef(link), ...data },
        };

        const delivery = await this.webhooks.create({ id, linkId: link.id, clickId, event, payload });
        await this.jobs.enqueue("webhook.deliver", { deliveryId: id });
        return delivery;
    }
}
