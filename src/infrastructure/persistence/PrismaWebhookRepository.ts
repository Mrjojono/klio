import type { Prisma, PrismaClient } from "@prisma/client";
import type { DeliveryStatus, WebhookDelivery } from "../../domain/entities/WebhookDelivery";
import type {
    IWebhookRepository,
    NewWebhookDelivery,
    Page,
    PageQuery,
    WebhookDeliveryStats,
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
