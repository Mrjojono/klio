/** Alerte quand le webhook d'un lien échoue à répétition (ADR-019). */
export type WebhookAlertSettings = {
    enabled: boolean;
    /** Échecs définitifs d'affilée, sans aucune livraison réussie entre eux. */
    threshold: number;
    emailAdmins: boolean;
};

export type WebhookOutage = {
    id: string;
    workspaceId: string;
    linkId: string | null;
    endpointId: string | null;
    startedAt: Date;
    failedCount: number;
    lastStatusCode: number | null;
    lastError: string | null;
};
