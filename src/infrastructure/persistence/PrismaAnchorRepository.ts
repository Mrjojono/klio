import type { PrismaClient } from "@prisma/client";
import type { Anchor } from "../../domain/entities/Anchor";
import type {
    IAnchorRepository,
    AuditLeafAssignment,
    LeafAssignment,
    NewAnchor,
    Page,
    PageQuery,
} from "../../domain/repositories";
import { paginate, toAnchor } from "./mappers";

const WITHOUT_LEAVES = {
    id: true,
    merkleRoot: true,
    leafCount: true,
    fromClickedAt: true,
    toClickedAt: true,
    status: true,
    chainId: true,
    contractAddress: true,
    txHash: true,
    blockNumber: true,
    error: true,
    createdAt: true,
    anchoredAt: true,
    auditCount: true,
} as const;

export class PrismaAnchorRepository implements IAnchorRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async createBatch(anchor: NewAnchor, assignments: LeafAssignment[], audits: AuditLeafAssignment[]): Promise<Anchor> {
        return this.prisma.$transaction(async (tx) => {
            const row = await tx.anchor.create({
                data: { ...anchor, leafCount: anchor.leaves.length, auditCount: audits.length },
                select: WITHOUT_LEAVES,
            });
            if (audits.length) {
                await tx.$executeRaw`
                    UPDATE "AuditEntry" AS a
                    SET "anchorId" = ${row.id}, "leafIndex" = v.idx, "leafHash" = v.leaf
                    FROM unnest(
                        ${audits.map((a) => a.entryId)}::text[],
                        ${audits.map((a) => a.leafIndex)}::int[],
                        ${audits.map((a) => a.leafHash)}::text[]
                    ) AS v(id, idx, leaf)
                    WHERE a."id" = v.id AND a."anchorId" IS NULL`;
            }
            if (assignments.length === 0) return toAnchor(row);
            // Une seule requête pour rattacher tout le lot (jusqu'à ANCHOR_BATCH_SIZE clics).
            await tx.$executeRaw`
                UPDATE "ClickEvent" AS c
                SET "anchorId" = ${row.id}, "leafIndex" = v.idx, "leafHash" = v.leaf
                FROM unnest(
                    ${assignments.map((a) => a.clickId)}::text[],
                    ${assignments.map((a) => a.leafIndex)}::int[],
                    ${assignments.map((a) => a.leafHash)}::text[]
                ) AS v(id, idx, leaf)
                WHERE c."id" = v.id AND c."anchorId" IS NULL`;
            return toAnchor(row);
        });
    }

    async findByRoot(root: string): Promise<Anchor | null> {
        const row = await this.prisma.anchor.findUnique({ where: { merkleRoot: root }, select: WITHOUT_LEAVES });
        return row ? toAnchor(row) : null;
    }

    async findById(id: string): Promise<Anchor | null> {
        const row = await this.prisma.anchor.findUnique({ where: { id }, select: WITHOUT_LEAVES });
        return row ? toAnchor(row) : null;
    }

    async findByIds(ids: string[]): Promise<Anchor[]> {
        if (ids.length === 0) return [];
        const rows = await this.prisma.anchor.findMany({
            where: { id: { in: ids } },
            select: WITHOUT_LEAVES,
            orderBy: { createdAt: "asc" },
        });
        return rows.map(toAnchor);
    }

    async findLeaves(id: string): Promise<string[]> {
        const row = await this.prisma.anchor.findUnique({ where: { id }, select: { leaves: true } });
        return row?.leaves ?? [];
    }

    async findUnconfirmed(limit: number): Promise<Anchor[]> {
        const rows = await this.prisma.anchor.findMany({
            where: { status: { in: ["COMMITTED", "SUBMITTED"] } },
            orderBy: { createdAt: "asc" },
            take: limit,
            select: WITHOUT_LEAVES,
        });
        return rows.map(toAnchor);
    }

    async markSubmitted(
        id: string,
        data: { chainId: number; contractAddress: string; txHash: string },
    ): Promise<void> {
        await this.prisma.anchor.update({
            where: { id },
            data: { ...data, status: "SUBMITTED", error: null },
        });
    }

    async markConfirmed(id: string, data: { blockNumber: bigint | null; anchoredAt: Date }): Promise<void> {
        await this.prisma.anchor.update({
            where: { id },
            data: { ...data, status: "CONFIRMED", error: null },
        });
    }

    async markError(id: string, error: string): Promise<void> {
        await this.prisma.anchor.update({ where: { id }, data: { error } });
    }

    async list(query: PageQuery): Promise<Page<Anchor>> {
        const rows = await this.prisma.anchor.findMany({
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: WITHOUT_LEAVES,
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(toAnchor), nextCursor: page.nextCursor };
    }
}
