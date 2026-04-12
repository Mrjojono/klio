import { PrismaClient, type DeliveryStatus as PrismaDeliveryStatus } from "@prisma/client";
import {
    DeliveryStatus,
    WebhookDelivery,
    type WebhookDeliveryProps,
} from "../../domain/entities/WebhookDelivery";
import type {
    IWebhookRepository,
    WebhookDeliveryStats,
    WebhookDeliverySummary,
} from "../../domain/repositories/IWebhookRepository";

function toDomainStatus(status: PrismaDeliveryStatus): DeliveryStatus {
    switch (status) {
        case "DELIVERED":
            return DeliveryStatus.DELIVERED;
        case "FAILED":
            return DeliveryStatus.FAILED;
        case "PENDING":
        default:
            return DeliveryStatus.PENDING;
    }
}

export class PrismaWebhookRepository implements IWebhookRepository {
    constructor(private prisma: PrismaClient) {}

    async getStatsByLinkId(linkId: string): Promise<WebhookDeliveryStats> {
        const [total, delivered, failed, pending, last] = await Promise.all([
            this.prisma.webhookDelivery.count({ where: { linkId } }),
            this.prisma.webhookDelivery.count({ where: { linkId, status: "DELIVERED" } }),
            this.prisma.webhookDelivery.count({ where: { linkId, status: "FAILED" } }),
            this.prisma.webhookDelivery.count({ where: { linkId, status: "PENDING" } }),
            this.prisma.webhookDelivery.findFirst({
                where: { linkId },
                orderBy: { createdAt: "desc" },
                select: { createdAt: true },
            }),
        ]);

        return {
            total,
            delivered,
            failed,
            pending,
            lastDeliveryAt: last?.createdAt ?? null,
        };
    }

    async findRecentByLinkId(linkId: string, limit: number): Promise<WebhookDelivery[]> {
        const rows = await this.prisma.webhookDelivery.findMany({
            where: { linkId },
            orderBy: { createdAt: "desc" },
            take: limit,
        });

        return rows.map((row) => {
            const props: WebhookDeliveryProps = {
                id: row.id,
                linkId: row.linkId,
                clickId: row.clickId,
                payload: row.payload,
                status: toDomainStatus(row.status),
                attempts: row.attempts,
                nextRetryAt: row.nextRetryAt,
                createdAt: row.createdAt,
            };
            return new WebhookDelivery(props);
        });
    }

    async findRecentSummariesByLinkId(
        linkId: string,
        limit: number,
    ): Promise<WebhookDeliverySummary[]> {
        const rows = await this.prisma.webhookDelivery.findMany({
            where: { linkId },
            orderBy: { createdAt: "desc" },
            take: limit,
            select: {
                id: true,
                clickId: true,
                status: true,
                attempts: true,
                createdAt: true,
            },
        });

        return rows.map((row) => ({
            id: row.id,
            clickId: row.clickId,
            status: toDomainStatus(row.status),
            attempts: row.attempts,
            createdAt: row.createdAt,
        }));
    }
}
