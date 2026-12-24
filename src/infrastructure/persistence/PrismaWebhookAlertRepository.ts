import { Prisma, type PrismaClient } from "@prisma/client";
import { DeliveryStatus } from "../../domain/entities/WebhookDelivery";
import type { IWebhookAlertRepository, NewWebhookOutage, OpenWebhookOutage } from "../../domain/repositories";
import type { WebhookAlertSettings, WebhookOutage } from "../../domain/webhookAlerts";

const settingsOf = ({ enabled, threshold, emailAdmins }: WebhookAlertSettings): WebhookAlertSettings => ({ enabled, threshold, emailAdmins });

export class PrismaWebhookAlertRepository implements IWebhookAlertRepository {
    constructor(private readonly prisma: PrismaClient) {}

    /** La ligne naît à la première lecture, avec les valeurs de départ de la base. */
    async settings(workspaceId: string): Promise<WebhookAlertSettings> {
        return settingsOf(await this.prisma.webhookAlertSettings.upsert({ where: { workspaceId }, create: { workspaceId }, update: {} }));
    }

    async saveSettings(workspaceId: string, input: WebhookAlertSettings): Promise<WebhookAlertSettings> {
        return settingsOf(
            await this.prisma.webhookAlertSettings.upsert({ where: { workspaceId }, create: { workspaceId, ...input }, update: input }),
        );
    }

    async failuresSinceLastDelivery(linkId: string): Promise<number> {
        const last = await this.prisma.webhookDelivery.aggregate({ where: { linkId, status: DeliveryStatus.DELIVERED }, _max: { deliveredAt: true } });
        const since = last._max.deliveredAt;
        return this.prisma.webhookDelivery.count({ where: { linkId, status: DeliveryStatus.FAILED, ...(since ? { updatedAt: { gt: since } } : {}) } });
    }

    async open(input: NewWebhookOutage): Promise<WebhookOutage | null> {
        try {
            return await this.prisma.webhookOutage.create({ data: { ...input, openLinkId: input.linkId } });
        } catch (err) {
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return null;
            throw err;
        }
    }

    async extend(linkId: string, state: Pick<WebhookOutage, "failedCount" | "lastStatusCode" | "lastError">): Promise<boolean> {
        const { count } = await this.prisma.webhookOutage.updateMany({ where: { openLinkId: linkId }, data: state });
        return count > 0;
    }

    async close(linkId: string, at: Date): Promise<void> {
        await this.prisma.webhookOutage.updateMany({ where: { openLinkId: linkId }, data: { openLinkId: null, endedAt: at } });
    }

    async listOpen(workspaceId: string, limit: number): Promise<OpenWebhookOutage[]> {
        const rows = await this.prisma.webhookOutage.findMany({
            // Webhook retiré du lien : la panne n'a plus d'objet.
            where: { workspaceId, endedAt: null, link: { webhookUrl: { not: null } } },
            include: { link: { select: { code: true } } },
            orderBy: { startedAt: "desc" },
            take: limit,
        });
        return rows.map(({ link, ...o }) => ({ ...o, code: link.code }));
    }
}
