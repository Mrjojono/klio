import { randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type {
    CampaignCounts,
    CampaignStats,
    CampaignStatus,
    CampaignTarget,
    PhishingCampaign,
} from "../../domain/entities/Security";
import type { ICampaignRepository, NewCampaign, NewCampaignTarget, Page, PageQuery } from "../../domain/repositories";
import { paginate } from "./mappers";

function toCampaign(row: Prisma.PhishingCampaignGetPayload<object>): PhishingCampaign {
    return { ...row, status: row.status as CampaignStatus };
}

export class PrismaCampaignRepository implements ICampaignRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(campaign: NewCampaign): Promise<PhishingCampaign> {
        return toCampaign(await this.prisma.phishingCampaign.create({ data: campaign }));
    }

    async findById(id: string): Promise<PhishingCampaign | null> {
        const row = await this.prisma.phishingCampaign.findUnique({ where: { id } });
        return row ? toCampaign(row) : null;
    }

    async list(query: PageQuery & { workspaceId: string }): Promise<Page<PhishingCampaign>> {
        const rows = await this.prisma.phishingCampaign.findMany({
            where: { workspaceId: query.workspaceId },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(toCampaign), nextCursor: page.nextCursor };
    }

    async delete(id: string): Promise<void> {
        await this.prisma.phishingCampaign.delete({ where: { id } });
    }

    async transition(id: string, from: CampaignStatus, to: CampaignStatus, at: Date): Promise<boolean> {
        const { count } = await this.prisma.phishingCampaign.updateMany({
            where: { id, status: from },
            data: { status: to, ...(to === "RUNNING" ? { launchedAt: at } : {}), ...(to === "ENDED" ? { endedAt: at } : {}) },
        });
        return count === 1;
    }

    async addTargets(campaignId: string, targets: NewCampaignTarget[]): Promise<number> {
        const { count } = await this.prisma.campaignTarget.createMany({
            data: targets.map((t) => ({ ...t, campaignId, token: randomBytes(18).toString("base64url") })),
            skipDuplicates: true,
        });
        return count;
    }

    async listTargets(campaignId: string, query: PageQuery): Promise<Page<CampaignTarget>> {
        const rows = await this.prisma.campaignTarget.findMany({
            where: { campaignId },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        return paginate(rows, query.limit);
    }

    async unsentTargetIds(campaignId: string): Promise<string[]> {
        const rows = await this.prisma.campaignTarget.findMany({
            where: { campaignId, sentAt: null, sendError: null },
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    findTarget(id: string): Promise<CampaignTarget | null> {
        return this.prisma.campaignTarget.findUnique({ where: { id } });
    }

    async findTargetByToken(token: string): Promise<(CampaignTarget & { campaign: PhishingCampaign }) | null> {
        const row = await this.prisma.campaignTarget.findUnique({ where: { token }, include: { campaign: true } });
        return row ? { ...row, campaign: toCampaign(row.campaign) } : null;
    }

    async markSent(id: string, at: Date): Promise<void> {
        await this.prisma.campaignTarget.update({ where: { id }, data: { sentAt: at, sendError: null } });
    }

    async markSendError(id: string, error: string): Promise<void> {
        await this.prisma.campaignTarget.update({ where: { id }, data: { sendError: error } });
    }

    async recordOpen(id: string, at: Date): Promise<void> {
        await this.prisma.campaignTarget.updateMany({ where: { id, openedAt: null }, data: { openedAt: at } });
    }

    async recordClick(id: string, at: Date): Promise<void> {
        await this.prisma.$transaction([
            this.prisma.campaignTarget.update({ where: { id }, data: { clickCount: { increment: 1 } } }),
            this.prisma.campaignTarget.updateMany({ where: { id, clickedAt: null }, data: { clickedAt: at } }),
            // Un clic implique une ouverture, même si les images étaient bloquées.
            this.prisma.campaignTarget.updateMany({ where: { id, openedAt: null }, data: { openedAt: at } }),
        ]);
    }

    async recordReport(id: string, at: Date): Promise<boolean> {
        const { count } = await this.prisma.campaignTarget.updateMany({
            where: { id, reportedAt: null },
            data: { reportedAt: at },
        });
        return count === 1;
    }

    async stats(campaignId: string): Promise<CampaignStats> {
        const rows = await this.prisma.$queryRaw<(CampaignCounts & { department: string | null })[]>`
            SELECT "department",
                   COUNT(*)::int            AS "targets",
                   COUNT("sentAt")::int     AS "sent",
                   COUNT("openedAt")::int   AS "opened",
                   COUNT("clickedAt")::int  AS "clicked",
                   COUNT("reportedAt")::int AS "reported"
            FROM "CampaignTarget"
            WHERE "campaignId" = ${campaignId}
            GROUP BY "department"
            ORDER BY "department" NULLS LAST`;
        const total: CampaignCounts = { targets: 0, sent: 0, opened: 0, clicked: 0, reported: 0 };
        for (const r of rows) {
            total.targets += r.targets;
            total.sent += r.sent;
            total.opened += r.opened;
            total.clicked += r.clicked;
            total.reported += r.reported;
        }
        return { ...total, byDepartment: rows };
    }
}
