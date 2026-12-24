import type { PrismaClient, ReportSchedule as Row } from "@prisma/client";
import type { ReportFrequency, ReportSchedule } from "../../domain/reports";
import type { IReportScheduleRepository, NewReportSchedule } from "../../domain/repositories";

const toSchedule = (r: Row): ReportSchedule => ({ ...r, frequency: r.frequency as ReportFrequency });

export class PrismaReportScheduleRepository implements IReportScheduleRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async list(workspaceId: string): Promise<ReportSchedule[]> {
        const rows = await this.prisma.reportSchedule.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } });
        return rows.map(toSchedule);
    }

    async create(input: NewReportSchedule): Promise<ReportSchedule> {
        return toSchedule(await this.prisma.reportSchedule.create({ data: input }));
    }

    async delete(id: string, workspaceId: string): Promise<ReportSchedule | null> {
        const row = await this.prisma.reportSchedule.findFirst({ where: { id, workspaceId } });
        if (!row) return null;
        await this.prisma.reportSchedule.deleteMany({ where: { id, workspaceId } });
        return toSchedule(row);
    }

    async due(now: Date, limit: number): Promise<ReportSchedule[]> {
        const rows = await this.prisma.reportSchedule.findMany({ where: { nextRunAt: { lte: now } }, orderBy: { nextRunAt: "asc" }, take: limit });
        return rows.map(toSchedule);
    }

    async claim(id: string, expected: Date, next: Date): Promise<boolean> {
        const { count } = await this.prisma.reportSchedule.updateMany({ where: { id, nextRunAt: expected }, data: { nextRunAt: next } });
        return count === 1;
    }

    async markResult(id: string, sentAt: Date | null, error: string | null): Promise<void> {
        await this.prisma.reportSchedule.updateMany({ where: { id }, data: { ...(sentAt ? { lastSentAt: sentAt } : {}), lastError: error } });
    }
}
