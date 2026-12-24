import { roleAtLeast, type MemberView, type Principal } from "../../domain/entities/Account";
import { BusinessRuleError, ForbiddenError, NotFoundError } from "../../domain/errors";
import { MAX_SCHEDULES_PER_WORKSPACE, nextRun, type ReportFrequency, type ReportSchedule } from "../../domain/reports";
import type {
    IAccountRepository,
    ILinkFolderRepository,
    IMarketingCampaignRepository,
    IReportScheduleRepository,
} from "../../domain/repositories";
import type { AuditLog } from "../audit/AuditLog";

export type ReportScheduleInput = {
    campaignId?: string | null;
    folderId?: string | null;
    frequency: ReportFrequency;
    timeZone: string;
    sendHour: number;
    recipientUserIds: string[];
};

export type ReportScheduleView = ReportSchedule & {
    scopeName: string | null;
    recipients: { userId: string; name: string; email: string }[];
};

/** Envois planifiés d'un workspace : lecture pour tous ses membres, réglage par les administrateurs. */
export class ReportSchedules {
    constructor(
        private readonly schedules: IReportScheduleRepository,
        private readonly campaigns: IMarketingCampaignRepository,
        private readonly folders: ILinkFolderRepository,
        private readonly accounts: Pick<IAccountRepository, "listMembers">,
        private readonly audit: AuditLog,
        private readonly emailConfigured: boolean,
    ) {}

    async list(p: Principal) {
        const [items, members] = await Promise.all([this.schedules.list(p.workspaceId), this.accounts.listMembers(p.workspaceId)]);
        return { items: await Promise.all(items.map((s) => this.view(s, members))), emailConfigured: this.emailConfigured };
    }

    async create(p: Principal, input: ReportScheduleInput, now = new Date()): Promise<ReportScheduleView> {
        this.admin(p);
        if (input.campaignId && input.folderId) throw new BusinessRuleError("INVALID_SCOPE", "Choose a campaign or a folder, not both");
        const campaign = input.campaignId ? await this.campaigns.findById(input.campaignId) : null;
        if (input.campaignId && campaign?.workspaceId !== p.workspaceId) throw new NotFoundError("Campaign");
        const folder = input.folderId ? await this.folders.findById(input.folderId) : null;
        if (input.folderId && folder?.workspaceId !== p.workspaceId) throw new NotFoundError("Folder");

        const members = await this.accounts.listMembers(p.workspaceId);
        const recipientUserIds = [...new Set(input.recipientUserIds)];
        if (!recipientUserIds.every((id) => members.some((m) => m.userId === id))) {
            throw new BusinessRuleError("RECIPIENT_NOT_MEMBER", "Reports are only sent to members of the workspace");
        }
        if ((await this.schedules.list(p.workspaceId)).length >= MAX_SCHEDULES_PER_WORKSPACE) {
            throw new BusinessRuleError("TOO_MANY_SCHEDULES", `At most ${MAX_SCHEDULES_PER_WORKSPACE} scheduled reports`);
        }
        const schedule = await this.schedules.create({
            workspaceId: p.workspaceId,
            campaignId: input.campaignId ?? null,
            folderId: input.folderId ?? null,
            frequency: input.frequency,
            timeZone: input.timeZone,
            sendHour: input.sendHour,
            recipientUserIds,
            nextRunAt: nextRun(input.frequency, now, input.timeZone, input.sendHour),
        });
        await this.record(p, schedule, "created", now);
        return this.view(schedule, members);
    }

    async delete(p: Principal, id: string, now = new Date()): Promise<void> {
        this.admin(p);
        const removed = await this.schedules.delete(id, p.workspaceId);
        if (!removed) throw new NotFoundError("Scheduled report");
        await this.record(p, removed, "deleted", now);
    }

    private admin(p: Principal) {
        if (!roleAtLeast(p.role, "ADMIN")) throw new ForbiddenError("Only admins change the scheduled reports");
    }

    /** Ni nom ni adresse dans le journal : seulement des identifiants. */
    private async record(p: Principal, s: ReportSchedule, action: "created" | "deleted", now: Date) {
        await this.audit.record(
            "report.changed",
            { type: "workspace", id: p.workspaceId, workspaceId: p.workspaceId },
            {
                action,
                scheduleId: s.id,
                frequency: s.frequency,
                campaignId: s.campaignId,
                folderId: s.folderId,
                recipientUserIds: s.recipientUserIds,
                byUserId: p.userId,
                byApiKeyId: p.apiKeyId,
            },
            now,
        );
    }

    private async view(s: ReportSchedule, members: MemberView[]): Promise<ReportScheduleView> {
        const scope = s.campaignId ? await this.campaigns.findById(s.campaignId) : s.folderId ? await this.folders.findById(s.folderId) : null;
        return {
            ...s,
            scopeName: scope?.name ?? null,
            recipients: members.filter((m) => s.recipientUserIds.includes(m.userId)).map((m) => ({ userId: m.userId, name: m.name, email: m.email })),
        };
    }
}
