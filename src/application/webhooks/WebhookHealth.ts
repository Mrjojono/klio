import { roleAtLeast, type Principal } from "../../domain/entities/Account";
import type { Link } from "../../domain/entities/Link";
import { ForbiddenError } from "../../domain/errors";
import type { IAccountRepository, IWebhookAlertRepository } from "../../domain/repositories";
import type { IMailer, Logger } from "../../domain/services";
import type { WebhookAlertSettings, WebhookOutage } from "../../domain/webhookAlerts";
import type { AuditLog } from "../audit/AuditLog";
import type { SecurityAlerts } from "../security/SecurityAlerts";

/** Webhooks affichés comme en panne : au-delà, la file des échecs reste la référence. */
const MAX_LISTED = 100;

/**
 * Suit les livraisons : une alerte par panne, refermée à la première livraison réussie.
 * Le webhook n'est jamais désactivé.
 */
export class WebhookHealth {
    constructor(
        private readonly outages: IWebhookAlertRepository,
        private readonly accounts: Pick<IAccountRepository, "listMembers" | "findWorkspace">,
        private readonly alerts: SecurityAlerts,
        private readonly mailer: IMailer | null,
        private readonly audit: AuditLog,
        private readonly config: { from?: string; consoleUrl?: string },
        private readonly logger: Logger,
    ) {}

    /** Ne lève jamais : l'alerte ne doit pas faire échouer la livraison. */
    async delivered(linkId: string, now = new Date()): Promise<void> {
        try {
            await this.outages.close(linkId, now);
        } catch (err) {
            this.logger.error({ err, linkId }, "webhook outage not closed");
        }
    }

    /** Après le dernier essai d'une livraison. Ne lève jamais. */
    async failed(link: Link, lastStatusCode: number | null, lastError: string, now = new Date()): Promise<void> {
        try {
            const settings = await this.outages.settings(link.workspaceId);
            if (!settings.enabled) return;
            const count = await this.outages.failuresSinceLastDelivery(link.id);
            const state = { failedCount: count, lastStatusCode, lastError: lastError.slice(0, 500) };
            if (await this.outages.extend(link.id, state)) return;
            if (count < settings.threshold) return;
            // Null : un autre processus vient de l'ouvrir et préviendra.
            const outage = await this.outages.open({ workspaceId: link.workspaceId, linkId: link.id, startedAt: now, ...state });
            if (!outage) return;
            await this.alerts.emit("webhook.failing", { linkId: link.id, workspaceId: link.workspaceId, code: link.code, failedCount: count, lastStatusCode });
            if (settings.emailAdmins) await this.email(link, outage);
        } catch (err) {
            this.logger.error({ err, linkId: link.id }, "webhook alert failed");
        }
    }

    list(p: Principal) {
        return this.outages.listOpen(p.workspaceId, MAX_LISTED);
    }

    settings(p: Principal): Promise<WebhookAlertSettings> {
        return this.outages.settings(p.workspaceId);
    }

    async updateSettings(p: Principal, input: WebhookAlertSettings, now = new Date()): Promise<WebhookAlertSettings> {
        if (!roleAtLeast(p.role, "ADMIN")) throw new ForbiddenError("Only admins change the webhook alerts");
        const from = await this.outages.settings(p.workspaceId);
        const to = await this.outages.saveSettings(p.workspaceId, input);
        await this.audit.record(
            "alerts.changed",
            { type: "workspace", id: p.workspaceId, workspaceId: p.workspaceId },
            { alerts: "webhooks", from, to, byUserId: p.userId, byApiKeyId: p.apiKeyId },
            now,
        );
        return to;
    }

    /** Ni l'adresse du webhook ni le message d'erreur : ils peuvent contenir un jeton. */
    private async email(link: Link, outage: WebhookOutage): Promise<void> {
        const { from, consoleUrl } = this.config;
        if (!this.mailer || !from) return;
        const ws = await this.accounts.findWorkspace(link.workspaceId);
        const name = (ws?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        const text = [
            `The webhook of /${link.code} in the workspace "${name}" failed ${outage.failedCount} times in a row.`,
            outage.lastStatusCode ? `Last answer: HTTP ${outage.lastStatusCode}.` : "Your endpoint could not be reached.",
            "",
            "Klio keeps sending new events. Once your endpoint works again, resend the failed ones from the console.",
            ...(consoleUrl ? ["", `Review: ${new URL("/webhooks", consoleUrl).href}`] : []),
        ].join("\n");
        const admins = (await this.accounts.listMembers(link.workspaceId)).filter((m) => roleAtLeast(m.role, "ADMIN"));
        for (const admin of admins) {
            await this.mailer.send({ to: admin.email, from, subject: `Webhook failing on /${link.code}`, text, headers: { "Auto-Submitted": "auto-generated" } });
        }
    }
}
