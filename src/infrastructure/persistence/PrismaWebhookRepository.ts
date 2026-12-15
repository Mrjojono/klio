import type { Prisma, PrismaClient } from "@prisma/client";
import type { DeliveryStatus, WebhookDelivery } from "../../domain/entities/WebhookDelivery";
import type {
    IWebhookRepository,
    NewWebhookDelivery,
    Page,
    PageQuery,
    WebhookDeliveryStats,
    WebhookReliability,
} from "../../domain/repositories";
import { paginate, toDelivery } from "./mappers";

export class PrismaWebhookRepository implements IWebhookRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(delivery: NewWebhookDelivery): Promise<WebhookDelivery> {
        const row = await this.prisma.webhookDelivery.create({
            data: {
                ...delivery,
                payload: delivery.payload as unknown as Prisma.InputJsonValue,
            },
        });
        return toDelivery(row);
    }

    async findById(id: string): Promise<WebhookDelivery | null> {
        const row = await this.prisma.webhookDelivery.findUnique({ where: { id } });
        return row ? toDelivery(row) : null;
    }

    async recordAttempt(
        id: string,
        data: Pick<WebhookDelivery, "status" | "attempts" | "lastStatusCode" | "lastError" | "deliveredAt">,
    ): Promise<void> {
        await this.prisma.webhookDelivery.update({ where: { id }, data });
    }

    async resetForRedelivery(id: string): Promise<void> {
        await this.prisma.webhookDelivery.update({
            where: { id },
            data: { status: "PENDING", lastError: null, lastStatusCode: null, deliveredAt: null },
        });
    }

    async list(
        linkId: string,
        query: PageQuery & { status?: DeliveryStatus },
    ): Promise<Page<WebhookDelivery>> {
        const rows = await this.prisma.webhookDelivery.findMany({
            where: { linkId, status: query.status },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(toDelivery), nextCursor: page.nextCursor };
    }

    async listByWorkspace(
        workspaceId: string,
        query: PageQuery & { status?: DeliveryStatus },
    ): Promise<Page<WebhookDelivery & { linkCode: string }>> {
        const rows = await this.prisma.webhookDelivery.findMany({
            where: { link: { workspaceId }, status: query.status },
            include: { link: { select: { code: true } } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map((r) => ({ ...toDelivery(r), linkCode: r.link.code })), nextCursor: page.nextCursor };
    }

    async reliability(workspaceId: string, since: Date): Promise<WebhookReliability> {
        const where = { link: { workspaceId }, createdAt: { gte: since } };
        const [groups, delivered, lastFailure, failing] = await Promise.all([
            this.prisma.webhookDelivery.groupBy({ by: ["status"], where, _count: { _all: true } }),
            this.prisma.webhookDelivery.aggregate({ where: { ...where, status: "DELIVERED" }, _avg: { attempts: true } }),
            this.prisma.webhookDelivery.findFirst({ where: { ...where, status: "FAILED" }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
            this.prisma.webhookDelivery.groupBy({
                by: ["linkId"],
                where: { ...where, status: "FAILED" },
                _count: { _all: true },
                orderBy: { _count: { linkId: "desc" } },
                take: 5,
            }),
        ]);
        const count = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
        const ok = count("DELIVERED");
        const ko = count("FAILED");
        const pending = count("PENDING");
        const codes = await this.prisma.link.findMany({ where: { id: { in: failing.map((f) => f.linkId) } }, select: { id: true, code: true } });
        return {
            since,
            total: ok + ko + pending,
            delivered: ok,
            failed: ko,
            pending,
            successRate: ok + ko ? ok / (ok + ko) : null,
            avgAttempts: delivered._avg.attempts,
            lastFailureAt: lastFailure?.updatedAt ?? null,
            failingLinks: failing.map((f) => ({
                linkId: f.linkId,
                code: codes.find((c) => c.id === f.linkId)?.code ?? "",
                failed: f._count._all,
            })),
        };
    }

    async failedIds(workspaceId: string, ids: string[] | null, limit: number): Promise<string[]> {
        const rows = await this.prisma.webhookDelivery.findMany({
            where: { link: { workspaceId }, status: "FAILED", ...(ids ? { id: { in: ids } } : {}) },
            orderBy: { createdAt: "asc" },
            take: limit,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    async statsByLink(linkId: string): Promise<WebhookDeliveryStats> {
        const [groups, last] = await Promise.all([
            this.prisma.webhookDelivery.groupBy({
                by: ["status"],
                where: { linkId },
                _count: { _all: true },
            }),
            this.prisma.webhookDelivery.findFirst({
                where: { linkId },
                orderBy: { createdAt: "desc" },
                select: { createdAt: true },
            }),
        ]);
        const count = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
        const delivered = count("DELIVERED");
        const failed = count("FAILED");
        const pending = count("PENDING");
        return {
            total: delivered + failed + pending,
            delivered,
            failed,
            pending,
            lastDeliveryAt: last?.createdAt ?? null,
        };
    }
}
