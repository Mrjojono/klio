import type { DeliveryStatus, WebhookDelivery } from "../entities/WebhookDelivery";

export type WebhookDeliveryStats = {
    total: number;
    delivered: number;
    failed: number;
    pending: number;
    lastDeliveryAt: Date | null;
};

export type WebhookDeliverySummary = {
    id: string;
    clickId: string;
    status: DeliveryStatus;
    attempts: number;
    createdAt: Date;
};

export interface IWebhookRepository {
    getStatsByLinkId(linkId: string): Promise<WebhookDeliveryStats>;
    findRecentByLinkId(linkId: string, limit: number): Promise<WebhookDelivery[]>;
    findRecentSummariesByLinkId(
        linkId: string,
        limit: number,
    ): Promise<WebhookDeliverySummary[]>;
}
