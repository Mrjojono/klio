import { Prisma, type PrismaClient } from "@prisma/client";
import type { Link, LinkPatch, LinkStatus } from "../../domain/entities/Link";
import { ConflictError, NotFoundError } from "../../domain/errors";
import type { ILinkRepository, LinkListQuery, Page } from "../../domain/repositories";
import { linkData, paginate, toLink } from "./mappers";

export class PrismaLinkRepository implements ILinkRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(link: Link): Promise<Link> {
        try {
            return await this.prisma.$transaction(async (tx) => {
                const row = await tx.link.create({
                    data: {
                        id: link.id,
                        workspaceId: link.workspaceId,
                        code: link.code,
                        createdAt: link.createdAt,
                        riskScore: link.riskScore,
                        lastScanAt: link.lastScanAt,
                        ...linkData(link),
                    },
                });
                // Après l'insertion : si le code vient d'être libéré par une suppression simultanée, on la voit.
                const retired = await tx.retiredCode.findUnique({ where: { code: link.code } });
                if (retired && retired.workspaceId !== link.workspaceId) {
                    throw new ConflictError("CODE_TAKEN", `Code "${link.code}" already exists`);
                }
                return toLink(row);
            });
        } catch (err) {
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
                throw new ConflictError("CODE_TAKEN", `Code "${link.code}" already exists`);
            }
            throw err;
        }
    }

    async findById(id: string): Promise<Link | null> {
        const row = await this.prisma.link.findUnique({ where: { id } });
        return row ? toLink(row) : null;
    }

    async findByCode(code: string): Promise<Link | null> {
        const row = await this.prisma.link.findUnique({ where: { code } });
        return row ? toLink(row) : null;
    }

    async update(link: Link, patch: LinkPatch): Promise<Link> {
        const { count } = await this.prisma.link.updateMany({
            where: { id: link.id, status: patch.status === undefined ? undefined : link.status },
            // `routing: null` doit effacer la colonne JSON.
            data: { ...patch, routing: patch.routing === null ? Prisma.DbNull : (patch.routing as Prisma.InputJsonValue | undefined) },
        });
        const current = await this.findById(link.id);
        if (!current) throw new NotFoundError("Link");
        if (count === 0) throw new ConflictError("LINK_CHANGED", "The link's status just changed: reload it and try again");
        return current;
    }

    async delete(id: string): Promise<void> {
        await this.prisma.link.delete({ where: { id } });
    }

    async isInGroups(id: string, { folderId, campaignId, qrPlaceId }: { folderId?: string; campaignId?: string; qrPlaceId?: string }): Promise<boolean> {
        const where = { id, folderId, qrPlaceId, campaigns: campaignId ? { some: { campaignId } } : undefined };
        return (await this.prisma.link.count({ where })) > 0;
    }

    async list(query: LinkListQuery): Promise<Page<Link>> {
        const where: Prisma.LinkWhereInput = {
            workspaceId: query.workspaceId,
            status: query.status,
            tags: query.tag ? { has: query.tag } : undefined,
            folderId: query.folderId === "none" ? null : query.folderId,
            qrPlaceId: query.qrPlaceId,
            code: query.codes ? { in: query.codes } : undefined,
            campaigns: query.campaignId ? { some: { campaignId: query.campaignId } } : undefined,
            OR: query.search
                ? [
                      { code: { contains: query.search, mode: "insensitive" } },
                      { targetUrl: { contains: query.search, mode: "insensitive" } },
                      { title: { contains: query.search, mode: "insensitive" } },
                  ]
                : undefined,
        };
        const rows = await this.prisma.link.findMany({
            where,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(toLink), nextCursor: page.nextCursor };
    }

    async transitionStatus(id: string, from: LinkStatus, to: LinkStatus): Promise<boolean> {
        const { count } = await this.prisma.link.updateMany({
            where: { id, status: from },
            data: { status: to },
        });
        return count === 1;
    }

    async block(id: string, reason: string, at: Date): Promise<boolean> {
        const { count } = await this.prisma.link.updateMany({
            where: { id, status: "ACTIVE" },
            data: { status: "BLOCKED", blockedReason: reason, blockedAt: at },
        });
        return count === 1;
    }

    async markScanned(id: string, riskScore: number, at: Date): Promise<void> {
        await this.prisma.link.updateMany({ where: { id }, data: { riskScore, lastScanAt: at } });
    }

    async findDueForRescan(before: Date, limit: number): Promise<Link[]> {
        const rows = await this.prisma.link.findMany({
            where: { status: "ACTIVE", OR: [{ lastScanAt: null }, { lastScanAt: { lt: before } }] },
            orderBy: { lastScanAt: { sort: "asc", nulls: "first" } },
            take: limit,
        });
        return rows.map(toLink);
    }

    async findExpiredActive(now: Date, limit: number): Promise<Link[]> {
        const rows = await this.prisma.link.findMany({
            where: { status: "ACTIVE", expiresAt: { lte: now } },
            take: limit,
        });
        return rows.map(toLink);
    }
}
