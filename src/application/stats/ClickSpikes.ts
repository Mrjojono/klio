import { roleAtLeast, type Principal } from "../../domain/entities/Account";
import {
    isSpike,
    SPIKE_QUIET_MS,
    SPIKE_WINDOW_MS,
    usualClicks,
    type ClickAlertSettings,
    type ClickSpike,
    type ClickSpikeView,
} from "../../domain/clickSpikes";
import type { Link } from "../../domain/entities/Link";
import { ForbiddenError, NotFoundError } from "../../domain/errors";
import type { IAccountRepository, IClickSpikeRepository, ILinkRepository, Page, PageQuery } from "../../domain/repositories";
import type { IMailer, Logger } from "../../domain/services";
import type { AuditLog } from "../audit/AuditLog";
import type { SecurityAlerts } from "../security/SecurityAlerts";
import type { WebhookEmitter } from "../webhooks/WebhookEmitter";

type NewSpike = { spike: ClickSpike; link: Link };

/**
 * Tâche périodique : compare les dix dernières minutes de chaque lien à son trafic habituel.
 * Une alerte par pic (webhook du lien, alerte globale, un e-mail par workspace et par passage).
 */
export class DetectClickSpikesUseCase {
    constructor(
        private readonly spikes: IClickSpikeRepository,
        private readonly links: ILinkRepository,
        private readonly webhooks: WebhookEmitter,
        private readonly alerts: SecurityAlerts,
        private readonly mail: SpikeMailer,
        private readonly logger: Logger,
    ) {}

    async execute(now = new Date()): Promise<{ opened: number; ongoing: number; closed: number }> {
        const from = new Date(now.getTime() - SPIKE_WINDOW_MS);
        const candidates = await this.spikes.candidates(from, now);
        const active = new Map((await this.spikes.activeFor(candidates.map((c) => c.linkId))).map((s) => [s.linkId, s]));
        const opened: (NewSpike & { emailAdmins: boolean })[] = [];
        let ongoing = 0;

        for (const c of candidates) {
            const current = active.get(c.linkId);
            // Pic en cours : garder le trafic d'avant le pic, pas une moyenne qu'il a gonflée.
            const usual = current?.usualClicks ?? usualClicks(c.previousClicks, c.previousSince, from);
            if (!isSpike(c.clicks, usual, c.settings)) continue;
            if (current) {
                await this.spikes.extend(current.id, { clicks: c.clicks, botClicks: c.botClicks }, now);
                ongoing++;
                continue;
            }
            const link = await this.links.findById(c.linkId);
            if (!link) continue;
            const spike = await this.spikes.open({
                workspaceId: c.workspaceId,
                linkId: c.linkId,
                startedAt: from,
                lastSeenAt: now,
                peakClicks: c.clicks,
                peakBotClicks: c.botClicks,
                usualClicks: usual,
                ...(await this.spikes.origins(c.linkId, from, now)),
            });
            // Null : un autre processus vient de l'ouvrir et préviendra.
            if (spike) opened.push({ spike, link, emailAdmins: c.settings.emailAdmins });
        }
        const closed = await this.spikes.closeQuiet(new Date(now.getTime() - SPIKE_QUIET_MS));
        await this.notify(opened);
        return { opened: opened.length, ongoing, closed };
    }

    private async notify(opened: (NewSpike & { emailAdmins: boolean })[]): Promise<void> {
        const byWorkspace = new Map<string, NewSpike[]>();
        for (const { spike, link, emailAdmins } of opened) {
            const data = {
                spikeId: spike.id,
                code: link.code,
                windowMinutes: SPIKE_WINDOW_MS / 60_000,
                clicks: spike.peakClicks,
                botClicks: spike.peakBotClicks,
                usualClicks: Math.round(spike.usualClicks * 10) / 10,
                topCountry: spike.topCountry,
                topReferer: spike.topReferer,
                topNetwork: spike.topNetwork,
                startedAt: spike.startedAt.toISOString(),
            };
            try {
                await this.webhooks.emit(link, "link.click_spike", data);
            } catch (err) {
                this.logger.error({ err, linkId: link.id }, "click spike webhook failed");
            }
            await this.alerts.emit("link.click_spike", { linkId: link.id, workspaceId: link.workspaceId, ...data });
            if (emailAdmins) byWorkspace.set(spike.workspaceId, [...(byWorkspace.get(spike.workspaceId) ?? []), { spike, link }]);
        }
        for (const [workspaceId, items] of byWorkspace) await this.mail.send(workspaceId, items);
    }
}

const MAX_LISTED = 10;

/** Un seul e-mail par workspace et par passage, aux propriétaires et administrateurs. */
export class SpikeMailer {
    constructor(
        private readonly mailer: IMailer | null,
        private readonly config: { from?: string; consoleUrl?: string },
        private readonly accounts: Pick<IAccountRepository, "listMembers" | "findWorkspace">,
        private readonly logger: Logger,
    ) {}

    async send(workspaceId: string, items: NewSpike[]): Promise<void> {
        const { from, consoleUrl } = this.config;
        if (!this.mailer || !from) return;
        try {
            const ws = await this.accounts.findWorkspace(workspaceId);
            const admins = (await this.accounts.listMembers(workspaceId)).filter((m) => roleAtLeast(m.role, "ADMIN"));
            const name = (ws?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
            const lines = items.slice(0, MAX_LISTED).map(({ spike: s, link }) => {
                const bots = Math.round((s.peakBotClicks / s.peakClicks) * 100);
                return `- /${link.code}: ${s.peakClicks} clicks in 10 minutes (usually about ${Math.round(s.usualClicks)}), ${bots}% from bots`;
            });
            if (items.length > MAX_LISTED) lines.push(`- and ${items.length - MAX_LISTED} more`);
            const text = [
                `Unusual click activity in the workspace "${name}":`,
                "",
                ...lines,
                "",
                "This can be a successful post, a newsletter, or robots. Klio has not blocked anything.",
                ...(consoleUrl ? ["", `Review: ${new URL("/alerts", consoleUrl).href}`] : []),
            ].join("\n");
            const subject = items.length === 1 ? `Unusual clicks on /${items[0]!.link.code}` : `Unusual clicks on ${items.length} links`;
            for (const admin of admins) {
                await this.mailer.send({ to: admin.email, from, subject, text, headers: { "Auto-Submitted": "auto-generated" } });
            }
        } catch (err) {
            this.logger.warn({ err, workspaceId }, "click spike e-mail failed");
        }
    }
}

/** Consultation des pics et réglage des alertes d'un workspace. */
export class ClickSpikeAdmin {
    constructor(
        private readonly spikes: IClickSpikeRepository,
        private readonly audit: AuditLog,
    ) {}

    list(p: Principal, query: PageQuery & { status?: "open" | "reviewed" }): Promise<Page<ClickSpikeView>> {
        return this.spikes.list({ ...query, workspaceId: p.workspaceId });
    }

    async review(p: Principal, id: string, now = new Date()): Promise<ClickSpikeView> {
        const spike = await this.spikes.review(id, p.workspaceId, p.userId, now);
        if (!spike) throw new NotFoundError("Click spike");
        return spike;
    }

    settings(p: Principal): Promise<ClickAlertSettings> {
        return this.spikes.settings(p.workspaceId);
    }

    async updateSettings(p: Principal, input: ClickAlertSettings, now = new Date()): Promise<ClickAlertSettings> {
        if (!roleAtLeast(p.role, "ADMIN")) throw new ForbiddenError("Only admins change the click alerts");
        const from = await this.spikes.settings(p.workspaceId);
        const to = await this.spikes.saveSettings(p.workspaceId, input);
        await this.audit.record(
            "alerts.changed",
            { type: "workspace", id: p.workspaceId, workspaceId: p.workspaceId },
            { from, to, byUserId: p.userId, byApiKeyId: p.apiKeyId },
            now,
        );
        return to;
    }
}
