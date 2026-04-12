// src/domain/entities/WebhookDelivery.ts

export enum DeliveryStatus {
    PENDING = "PENDING",
    DELIVERED = "DELIVERED",
    FAILED = "FAILED",
}

export type WebhookDeliveryProps = {
    id: string;
    linkId: string;
    clickId: string;
    payload: unknown;          // le JSON envoyé dans le webhook
    status: DeliveryStatus;
    attempts: number;
    nextRetryAt?: Date | null;
    createdAt?: Date;
};

export class WebhookDelivery {
    id: string;
    linkId: string;
    clickId: string;
    payload: unknown;
    status: DeliveryStatus;
    attempts: number;
    nextRetryAt: Date | null;
    createdAt: Date;

    constructor(props: WebhookDeliveryProps) {
        this.id = props.id;
        this.linkId = props.linkId;
        this.clickId = props.clickId;
        this.payload = props.payload;
        this.status = props.status;
        this.attempts = props.attempts;
        this.nextRetryAt = props.nextRetryAt ?? null;
        this.createdAt = props.createdAt ?? new Date();
    }
}