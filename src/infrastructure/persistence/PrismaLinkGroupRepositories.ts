import { Prisma, type PrismaClient } from "@prisma/client";
import type { LinkFolder, MarketingCampaign, WithLinkCount } from "../../domain/entities/LinkGroups";
import { ConflictError } from "../../domain/errors";
import type {
    ILinkFolderRepository,
    IMarketingCampaignRepository,
    MarketingCampaignInput,
    Page,
    PageQuery,
} from "../../domain/repositories";
import { paginate } from "./mappers";

const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

export class PrismaLinkFolderRepository implements ILinkFolderRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async list(workspaceId: string): Promise<WithLinkCount<LinkFolder>[]> {
        const rows = await this.prisma.linkFolder.findMany({
            where: { workspaceId },
            orderBy: { name: "asc" },
            include: { _count: { select: { links: true } } },
        });
        return rows.map(({ _count, ...f }) => ({ ...f, linkCount: _count.links }));
    }

    findById(id: string): Promise<LinkFolder | null> {
        return this.prisma.linkFolder.findUnique({ where: { id } });
    }

    async create(workspaceId: string, name: string): Promise<LinkFolder> {
        try {
            return await this.prisma.linkFolder.create({ data: { workspaceId, name } });
        } catch (err) {
            if (isUniqueViolation(err)) throw new ConflictError("FOLDER_NAME_TAKEN", `A folder named "${name}" already exists`);
            throw err;
        }
    }

    async rename(id: string, name: string): Promise<LinkFolder> {
        try {
            return await this.prisma.linkFolder.update({ where: { id }, data: { name } });
        } catch (err) {
            if (isUniqueViolation(err)) throw new ConflictError("FOLDER_NAME_TAKEN", `A folder named "${name}" already exists`);
            throw err;
        }
    }

    async delete(id: string): Promise<void> {
        await this.prisma.linkFolder.delete({ where: { id } });
    }
}

export class PrismaMarketingCampaignRepository implements IMarketingCampaignRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async list(query: PageQuery & { workspaceId: string; search?: string }): Promise<Page<WithLinkCount<MarketingCampaign>>> {
        const rows = await this.prisma.marketingCampaign.findMany({
            where: {
                workspaceId: query.workspaceId,
                name: query.search ? { contains: query.search, mode: "insensitive" } : undefined,
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            include: { _count: { select: { links: true } } },
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(({ _count, ...c }) => ({ ...c, linkCount: _count.links })), nextCursor: page.nextCursor };
    }

    async findById(id: string): Promise<WithLinkCount<MarketingCampaign> | null> {
        const row = await this.prisma.marketingCampaign.findUnique({ where: { id }, include: { _count: { select: { links: true } } } });
        if (!row) return null;
        const { _count, ...c } = row;
        return { ...c, linkCount: _count.links };
    }

    async create(workspaceId: string, input: MarketingCampaignInput): Promise<MarketingCampaign> {
        try {
            return await this.prisma.marketingCampaign.create({ data: { workspaceId, ...input } });
        } catch (err) {
            if (isUniqueViolation(err)) throw new ConflictError("CAMPAIGN_NAME_TAKEN", `A campaign named "${input.name}" already exists`);
            throw err;
        }
    }

    async update(id: string, input: Partial<MarketingCampaignInput>): Promise<MarketingCampaign> {
        try {
            return await this.prisma.marketingCampaign.update({ where: { id }, data: input });
        } catch (err) {
            if (isUniqueViolation(err)) throw new ConflictError("CAMPAIGN_NAME_TAKEN", `A campaign named "${input.name}" already exists`);
            throw err;
        }
    }

    async delete(id: string): Promise<void> {
        await this.prisma.marketingCampaign.delete({ where: { id } });
    }

    async addLinks(campaignId: string, linkIds: string[]): Promise<void> {
        await this.prisma.marketingCampaignLink.createMany({ data: linkIds.map((linkId) => ({ campaignId, linkId })), skipDuplicates: true });
    }

    async removeLinks(campaignId: string, linkIds: string[]): Promise<void> {
        await this.prisma.marketingCampaignLink.deleteMany({ where: { campaignId, linkId: { in: linkIds } } });
    }

    async forLink(linkId: string): Promise<MarketingCampaign[]> {
        const rows = await this.prisma.marketingCampaignLink.findMany({
            where: { linkId },
            include: { campaign: true },
            orderBy: { addedAt: "desc" },
        });
        return rows.map((r) => r.campaign);
    }
}
