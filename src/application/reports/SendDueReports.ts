import type { AnalyticsScope, IClickAnalytics } from "../../domain/analytics";
import { nextRun, reportPeriod, type ReportSchedule } from "../../domain/reports";
import type {
    IAccountRepository,
    ILinkFolderRepository,
    IMarketingCampaignRepository,
    IReportScheduleRepository,
} from "../../domain/repositories";
import type { IMailer, Logger } from "../../domain/services";
import { formatAmount } from "../../shared/money";

const PER_PASS = 50;
const TOP_LINKS = 5;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 80);

/** « +12% », ou rien quand la période précédente est vide. */
function change(now: number, before: number): string {
    if (!before) return "";
    const pct = Math.round(((now - before) / before) * 100);
    return ` (${pct > 0 ? "+" : ""}${pct}% vs previous period)`;
}

/**
 * Tâche périodique : envoie les rapports arrivés à échéance. Une échéance est réservée avant
 * l'envoi (jamais deux fois le même rapport) ; un échec est noté, sans nouvel essai.
 */
export class SendDueReportsUseCase {
    constructor(
        private readonly schedules: IReportScheduleRepository,
        private readonly analytics: IClickAnalytics,
        private readonly campaigns: IMarketingCampaignRepository,
        private readonly folders: ILinkFolderRepository,
        private readonly accounts: Pick<IAccountRepository, "listMembers" | "findWorkspace">,
        private readonly mailer: IMailer | null,
        private readonly config: { from?: string; consoleUrl?: string },
        private readonly logger: Logger,
    ) {}

    async execute(now = new Date()): Promise<{ sent: number; failed: number }> {
        let sent = 0;
        let failed = 0;
        for (const s of await this.schedules.due(now, PER_PASS)) {
            const next = nextRun(s.frequency, now, s.timeZone, s.sendHour);
            if (!(await this.schedules.claim(s.id, s.nextRunAt, next))) continue;
            try {
                await this.send(s);
                await this.schedules.markResult(s.id, now, null);
                sent++;
            } catch (err) {
                failed++;
                this.logger.warn({ err, scheduleId: s.id }, "scheduled report failed");
                await this.schedules.markResult(s.id, null, err instanceof Error ? err.message.slice(0, 500) : "send failed");
            }
        }
        return { sent, failed };
    }

    private async send(s: ReportSchedule): Promise<void> {
        const { from, consoleUrl } = this.config;
        if (!this.mailer || !from) throw new Error("E-mail sending is not configured (SMTP_URL, MAIL_FROM)");
        const members = (await this.accounts.listMembers(s.workspaceId)).filter((m) => s.recipientUserIds.includes(m.userId));
        if (!members.length) throw new Error("No recipient is still a member of the workspace");

        // La période de l'échéance, même si l'envoi a pris du retard.
        const period = reportPeriod(s.frequency, s.nextRunAt, s.timeZone);
        const range = { from: period.from, to: period.to, includeBots: false, timeZone: s.timeZone };
        const length = period.to.getTime() - period.from.getTime();
        const previous = { ...range, from: new Date(period.from.getTime() - length), to: period.from };
        const scope: AnalyticsScope = { workspaceId: s.workspaceId, campaignId: s.campaignId ?? undefined, folderId: s.folderId ?? undefined };
        const [summary, before, top, conversions, workspace, named] = await Promise.all([
            this.analytics.summary(scope, range),
            this.analytics.summary(scope, previous),
            this.analytics.topLinks(scope, range, TOP_LINKS),
            this.analytics.conversions(scope, range),
            this.accounts.findWorkspace(s.workspaceId),
            s.campaignId ? this.campaigns.findById(s.campaignId) : s.folderId ? this.folders.findById(s.folderId) : null,
        ]);

        const name = oneLine(named?.name ?? workspace?.name ?? "Klio");
        const dates = `${period.firstDay} to ${period.lastDay}`;
        const lines = [
            `${s.frequency === "WEEKLY" ? "Weekly" : "Monthly"} report for "${name}", ${dates} (${s.timeZone}).`,
            "",
            `Clicks: ${summary.clicks}${change(summary.clicks, before.clicks)}`,
            `Visitors: ${summary.uniqueVisitors}${change(summary.uniqueVisitors, before.uniqueVisitors)}`,
            `Bot clicks filtered out: ${summary.botClicks}`,
        ];
        const sales = conversions.filter((c) => c.type === "SALE");
        const leads = conversions.filter((c) => c.type === "LEAD").reduce((n, c) => n + c.count, 0);
        if (leads) lines.push(`Leads: ${leads}`);
        for (const c of sales) lines.push(`Sales: ${c.count} (${formatAmount(c.amount, c.currency)})`);
        if (top.length) lines.push("", "Top links:", ...top.map((l) => `- /${l.code}: ${l.clicks} clicks`));
        if (consoleUrl) {
            const url = new URL("/analytics/report", consoleUrl);
            url.searchParams.set("from", period.firstDay);
            url.searchParams.set("to", period.lastDay);
            if (s.campaignId) url.searchParams.set("campaignId", s.campaignId);
            if (s.folderId) url.searchParams.set("folderId", s.folderId);
            lines.push("", `Full report: ${url.href}`);
        }

        const subject = `${name}: ${summary.clicks} clicks, ${dates}`;
        const text = lines.join("\n");
        for (const m of members) {
            await this.mailer.send({ to: m.email, from, subject, text, headers: { "Auto-Submitted": "auto-generated" } });
        }
    }
}
