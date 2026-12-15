import type { Scope } from "../../domain/entities/Account";
import type { CampaignStats, PhishingCampaign } from "../../domain/entities/Security";
import { BusinessRuleError, NotFoundError } from "../../domain/errors";
import type { ICampaignRepository, NewCampaignTarget, Page, PageQuery } from "../../domain/repositories";
import type { IJobQueue, IMailer, IUserAgentParser, Logger } from "../../domain/services";
import type { AuditLog } from "../audit/AuditLog";
import type { SecurityAlerts } from "../security/SecurityAlerts";

export const CAMPAIGN_HEADER = "X-Klio-Simulation";
const MAX_CAMPAIGN_AGE_MS = 366 * 86_400_000;

export type CreateCampaignInput = {
    name: string;
    subject: string;
    fromName: string;
    fromEmail: string;
    html: string;
    text?: string;
    trainingUrl?: string;
    anonymized?: boolean;
    /** Personne (direction, RSSI) qui a autorisé l'exercice. */
    authorizedBy: string;
    /** Date à laquelle les employés ont été informés que des exercices auraient lieu. */
    employeesInformedAt: Date;
};

/**
 * Exercices de sensibilisation au phishing. Garde-fous : autorisation nommée, employés
 * informés au préalable, aucune collecte de mot de passe (le clic mène à une page de
 * formation), résultats agrégés par défaut.
 */
export class CampaignAdmin {
    constructor(
        private readonly campaigns: ICampaignRepository,
        private readonly jobs: IJobQueue,
        private readonly mailerConfigured: boolean,
        private readonly audit: AuditLog | null = null,
    ) {}

    async create(input: CreateCampaignInput, scope: Scope, now = new Date()): Promise<PhishingCampaign> {
        if (!input.html.includes("{{link}}") && !(input.text ?? "").includes("{{link}}")) {
            throw new BusinessRuleError("TEMPLATE_WITHOUT_LINK", "The template needs a {{link}} placeholder");
        }
        if (input.employeesInformedAt > now) {
            throw new BusinessRuleError("EMPLOYEES_NOT_INFORMED", "Employees must be informed before the campaign is created");
        }
        if (now.getTime() - input.employeesInformedAt.getTime() > MAX_CAMPAIGN_AGE_MS) {
            throw new BusinessRuleError("NOTICE_TOO_OLD", "The notice to employees is more than a year old: inform them again");
        }
        return this.campaigns.create({
            workspaceId: scope.workspaceId,
            name: input.name,
            subject: input.subject,
            fromName: input.fromName,
            fromEmail: input.fromEmail,
            html: input.html,
            text: input.text ?? null,
            trainingUrl: input.trainingUrl ?? null,
            anonymized: input.anonymized ?? true,
            authorizedBy: input.authorizedBy,
            employeesInformedAt: input.employeesInformedAt,
        });
    }

    async get(id: string, scope: Scope): Promise<{ campaign: PhishingCampaign; stats: CampaignStats }> {
        const campaign = await this.require(id, scope);
        return { campaign, stats: await this.campaigns.stats(id) };
    }

    list(query: PageQuery, scope: Scope): Promise<Page<PhishingCampaign>> {
        return this.campaigns.list({ ...query, workspaceId: scope.workspaceId });
    }

    async addTargets(id: string, targets: NewCampaignTarget[], scope: Scope): Promise<{ added: number }> {
        const campaign = await this.require(id, scope);
        if (campaign.status === "ENDED") throw new BusinessRuleError("CAMPAIGN_ENDED", "Campaign has ended");
        const cleaned = targets.map((t) => ({ ...t, email: t.email.trim().toLowerCase() }));
        const added = await this.campaigns.addTargets(id, cleaned);
        // Cibles ajoutées en cours de campagne : envoi immédiat.
        if (campaign.status === "RUNNING") await this.enqueueUnsent(id);
        return { added };
    }

    async listTargets(id: string, query: PageQuery, scope: Scope) {
        const campaign = await this.require(id, scope);
        if (campaign.anonymized) {
            throw new BusinessRuleError("CAMPAIGN_ANONYMIZED", "Individual results are not available for an anonymized campaign");
        }
        return this.campaigns.listTargets(id, query);
    }

    async launch(id: string, scope: Scope, now = new Date()): Promise<{ queued: number }> {
        if (!this.mailerConfigured) throw new BusinessRuleError("MAILER_NOT_CONFIGURED", "E-mail sending is not configured: set SMTP_URL and MAIL_FROM on the server");
        const campaign = await this.require(id, scope);
        if (campaign.status !== "DRAFT") throw new BusinessRuleError("CAMPAIGN_NOT_DRAFT", `Campaign is ${campaign.status}`);
        const { targets } = await this.campaigns.stats(id);
        if (targets === 0) throw new BusinessRuleError("CAMPAIGN_WITHOUT_TARGETS", "Add targets before launching");
        if (!(await this.campaigns.transition(id, "DRAFT", "RUNNING", now))) {
            throw new BusinessRuleError("CAMPAIGN_NOT_DRAFT", "Campaign is no longer a draft");
        }
        const queued = await this.enqueueUnsent(id);
        // Trace opposable : qui a autorisé l'exercice et quand les employés ont été informés.
        await this.audit?.record("campaign.launched", { type: "campaign", id, workspaceId: campaign.workspaceId }, {
            name: campaign.name,
            authorizedBy: campaign.authorizedBy,
            employeesInformedAt: campaign.employeesInformedAt.toISOString(),
            anonymized: campaign.anonymized,
            targets,
        }, now);
        return { queued };
    }

    async end(id: string, scope: Scope, now = new Date()): Promise<PhishingCampaign> {
        await this.require(id, scope);
        const ended =
            (await this.campaigns.transition(id, "RUNNING", "ENDED", now)) ||
            (await this.campaigns.transition(id, "DRAFT", "ENDED", now));
        if (ended) {
            const { targets, sent, opened, clicked, reported } = await this.campaigns.stats(id);
            await this.audit?.record("campaign.ended", { type: "campaign", id, workspaceId: scope.workspaceId }, { targets, sent, opened, clicked, reported }, now);
        }
        return this.require(id, scope);
    }

    async delete(id: string, scope: Scope): Promise<void> {
        await this.require(id, scope);
        await this.campaigns.delete(id);
    }

    private async enqueueUnsent(id: string): Promise<number> {
        const ids = await this.campaigns.unsentTargetIds(id);
        for (const targetId of ids) await this.jobs.enqueue("campaign.send", { targetId });
        return ids.length;
    }

    /** Une campagne d'un autre workspace est introuvable. */
    private async require(id: string, scope: Scope): Promise<PhishingCampaign> {
        const campaign = await this.campaigns.findById(id);
        if (!campaign || campaign.workspaceId !== scope.workspaceId) throw new NotFoundError("Campaign");
        return campaign;
    }
}

function escapeHtml(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderTemplate(template: string, vars: Record<string, string>, html: boolean): string {
    return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key: string) => {
        if (!(key in vars)) return whole;
        const value = vars[key]!;
        // Le lien et le pixel sont produits par Klio : insérés tels quels.
        return html && key !== "link" && key !== "trackingPixel" ? escapeHtml(value) : value;
    });
}

export class SendCampaignEmailUseCase {
    constructor(
        private readonly campaigns: ICampaignRepository,
        private readonly mailer: IMailer | null,
        private readonly baseUrl: string,
        private readonly logger: Logger,
    ) {}

    /** "skipped" : campagne terminée ou déjà envoyé. Lève une erreur si l'envoi échoue (nouvel essai). */
    async execute(targetId: string, finalAttempt: boolean, now = new Date()): Promise<"sent" | "skipped"> {
        const target = await this.campaigns.findTarget(targetId);
        if (!target || target.sentAt) return "skipped";
        const campaign = await this.campaigns.findById(target.campaignId);
        if (!campaign || campaign.status !== "RUNNING" || !this.mailer) return "skipped";

        const base = this.baseUrl.replace(/\/$/, "");
        const link = `${base}/p/${target.token}`;
        const vars = {
            firstName: target.firstName ?? "",
            email: target.email,
            department: target.department ?? "",
            link,
            trackingPixel: `<img src="${link}/o.gif" width="1" height="1" alt="" style="display:none">`,
        };
        try {
            await this.mailer.send({
                to: target.email,
                from: `"${campaign.fromName.replace(/"/g, "")}" <${campaign.fromEmail}>`,
                subject: renderTemplate(campaign.subject, vars, false),
                html: renderTemplate(campaign.html, vars, true),
                text: campaign.text ? renderTemplate(campaign.text, vars, false) : `${link}`,
                // Permet au serveur mail de reconnaître (et laisser passer) l'exercice.
                headers: { [CAMPAIGN_HEADER]: campaign.id },
            });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (finalAttempt) await this.campaigns.markSendError(targetId, message.slice(0, 500));
            this.logger.warn({ targetId, err: message }, "campaign email failed");
            throw err;
        }
        await this.campaigns.markSent(targetId, now);
        return "sent";
    }
}

export type TrackedClick = { trainingUrl: string | null; campaignName: string } | null;

/** Ouvertures, clics et signalements. Les robots (passerelles mail qui pré-ouvrent) sont ignorés. */
export class CampaignTracker {
    constructor(
        private readonly campaigns: ICampaignRepository,
        private readonly userAgents: IUserAgentParser,
        private readonly alerts: SecurityAlerts,
    ) {}

    async open(token: string, userAgent: string, now = new Date()): Promise<void> {
        const target = await this.campaigns.findTargetByToken(token);
        if (!target || target.campaign.status !== "RUNNING" || this.userAgents.parse(userAgent).isBot) return;
        await this.campaigns.recordOpen(target.id, now);
    }

    async click(token: string, userAgent: string, now = new Date()): Promise<TrackedClick> {
        const target = await this.campaigns.findTargetByToken(token);
        if (!target) return null;
        if (target.campaign.status === "RUNNING" && !this.userAgents.parse(userAgent).isBot) {
            await this.campaigns.recordClick(target.id, now);
        }
        return { trainingUrl: target.campaign.trainingUrl, campaignName: target.campaign.name };
    }

    /** Signalement de l'e-mail d'exercice (bon réflexe). Renvoie true au premier signalement. */
    async report(token: string, now = new Date()): Promise<boolean> {
        const target = await this.campaigns.findTargetByToken(token);
        if (!target || target.campaign.status === "DRAFT") return false;
        const first = await this.campaigns.recordReport(target.id, now);
        if (first) {
            await this.alerts.emit("campaign.reported", {
                campaignId: target.campaignId,
                ...(target.campaign.anonymized ? {} : { targetId: target.id }),
            });
        }
        return first;
    }
}
