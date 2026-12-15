import type { Prisma, PrismaClient } from "@prisma/client";
import type { AuditEntry, AuditKind, AuditSubjectType } from "../../domain/entities/Audit";
import type { IAuditRepository, NewAuditEntry, Page, PageQuery } from "../../domain/repositories";
import { paginate } from "./mappers";

function toEntry(row: Prisma.AuditEntryGetPayload<object>): AuditEntry {
    return {
        ...row,
        kind: row.kind as AuditKind,
        subjectType: row.subjectType as AuditSubjectType,
        payload: row.payload as Record<string, unknown>,
    };
}

/** Append-only : aucune méthode de modification ni de suppression. */
export class PrismaAuditRepository implements IAuditRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async append(entry: NewAuditEntry): Promise<AuditEntry> {
        return toEntry(
            await this.prisma.auditEntry.create({
                data: { ...entry, payload: entry.payload as Prisma.InputJsonValue },
            }),
        );
    }

    async findById(id: string): Promise<AuditEntry | null> {
        const row = await this.prisma.auditEntry.findUnique({ where: { id } });
        return row ? toEntry(row) : null;
    }

    async list(
        query: PageQuery & { kind?: AuditKind; subjectId?: string; workspaceId: string; includePlatform?: boolean },
    ): Promise<Page<AuditEntry>> {
        const rows = await this.prisma.auditEntry.findMany({
            where: {
                kind: query.kind,
                subjectId: query.subjectId,
                OR: [{ workspaceId: query.workspaceId }, ...(query.includePlatform ? [{ workspaceId: null }] : [])],
            },
            orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(toEntry), nextCursor: page.nextCursor };
    }

    async findAnchorable(before: Date, limit: number): Promise<AuditEntry[]> {
        const rows = await this.prisma.auditEntry.findMany({
            where: { anchorId: null, createdAt: { lt: before } },
            orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
            take: limit,
        });
        return rows.map(toEntry);
    }
}
