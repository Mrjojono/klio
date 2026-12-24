import type { WebhookEvent } from "./WebhookDelivery";

/** Adresse d'un workspace : reçoit les événements choisis de tous ses liens (ADR-020). */
export type WebhookEndpoint = {
    id: string;
    workspaceId: string;
    url: string;
    secret: string;
    events: WebhookEvent[];
    enabled: boolean;
    createdAt: Date;
};

/** Limite technique : chaque événement est envoyé à chacune des adresses abonnées. */
export const MAX_ENDPOINTS_PER_WORKSPACE = 10;
