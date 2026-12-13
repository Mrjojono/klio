import { randomUUID } from "node:crypto";
import type { IJobQueue, IWebhookTransport, IWebhookUrlPolicy, JobMap, Logger, SecurityAlertType } from "../../domain/services";

/**
 * Alertes pour l'équipe sécurité (SIEM, Slack, Teams…) : un webhook global signé,
 * distinct des webhooks par lien. Envoi via la file, avec nouvelles tentatives.
 */
export class SecurityAlerts {
    constructor(
        private readonly jobs: IJobQueue,
        private readonly enabled: boolean,
        private readonly logger: Logger,
    ) {}

    async emit(type: SecurityAlertType, data: Record<string, unknown>): Promise<void> {
        if (!this.enabled) return;
        try {
            await this.jobs.enqueue("security.alert", {
                id: `alert_${randomUUID()}`,
                type,
                createdAt: new Date().toISOString(),
                data,
            });
        } catch (err) {
            this.logger.error({ err, type }, "security alert enqueue failed");
        }
    }
}

export class DeliverSecurityAlertUseCase {
    constructor(
        private readonly target: { url: string; secret: string } | null,
        private readonly policy: IWebhookUrlPolicy,
        private readonly transport: IWebhookTransport,
    ) {}

    /** Lève une erreur en cas d'échec : la file réessaie. */
    async execute(alert: JobMap["security.alert"]): Promise<number | null> {
        if (!this.target) return null;
        await this.policy.assertAllowed(this.target.url);
        const { statusCode } = await this.transport.send({ url: this.target.url, secret: this.target.secret, payload: alert });
        if (statusCode < 200 || statusCode >= 300) throw new Error(`security webhook responded ${statusCode}`);
        return statusCode;
    }
}
