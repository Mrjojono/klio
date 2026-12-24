export enum DeliveryStatus {
    PENDING = "PENDING",
    DELIVERED = "DELIVERED",
    FAILED = "FAILED",
}

export const WEBHOOK_EVENTS = [
    "click.created",
    "link.expired",
    "link.disabled",
    "link.blocked",
    "link.click_spike",
    "conversion.created",
    "webhook.test",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Corps envoyé au destinataire : `id` sert aussi d'en-tête `webhook-id`. */
export type WebhookPayload = {
    id: string;
    type: WebhookEvent;
    createdAt: string;
    data: Record<string, unknown>;
};

export type WebhookDelivery = {
    id: string;
    /** Null pour l'essai d'une adresse de workspace. */
    linkId: string | null;
    /** Null pour le webhook propre à un lien. */
    endpointId: string | null;
    clickId: string | null;
    event: WebhookEvent;
    payload: WebhookPayload;
    status: DeliveryStatus;
    attempts: number;
    lastStatusCode: number | null;
    lastError: string | null;
    deliveredAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
};
