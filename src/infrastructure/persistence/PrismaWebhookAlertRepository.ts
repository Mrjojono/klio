import { Prisma, type PrismaClient } from "@prisma/client";
import { DeliveryStatus } from "../../domain/entities/WebhookDelivery";
import type { IWebhookAlertRepository, NewWebhookOutage, OpenWebhookOutage, WebhookTargetRef } from "../../domain/repositories";
import { hostOf } from "../../shared/host";
import type { WebhookAlertSettings, WebhookOutage } from "../../domain/webhookAlerts";

const keyOf = (t: WebhookTargetRef) => (t.endpointId ?? t.linkId)!;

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

    async failuresSinceLastDelivery({ linkId, endpointId }: WebhookTargetRef): Promise<number> {
        const of = endpointId ? { endpointId } : { linkId, endpointId: null };
        const last = await this.prisma.webhookDelivery.aggregate({ where: { ...of, status: DeliveryStatus.DELIVERED }, _max: { deliveredAt: true } });
        const since = last._max.deliveredAt;
        return this.prisma.webhookDelivery.count({ where: { ...of, status: DeliveryStatus.FAILED, ...(since ? { updatedAt: { gt: since } } : {}) } });
    }

    async open(input: NewWebhookOutage): Promise<WebhookOutage | null> {
        try {
            return await this.prisma.webhookOutage.create({ data: { ...input, openKey: keyOf(input) } });
        } catch (err) {
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return null;
            throw err;
        }
    }

    async extend(target: WebhookTargetRef, state: Pick<WebhookOutage, "failedCount" | "lastStatusCode" | "lastError">): Promise<boolean> {
        const { count } = await this.prisma.webhookOutage.updateMany({ where: { openKey: keyOf(target) }, data: state });
        return count > 0;
    }

    async close(target: WebhookTargetRef, at: Date): Promise<void> {
        await this.prisma.webhookOutage.updateMany({ where: { openKey: keyOf(target) }, data: { openKey: null, endedAt: at } });
    }

    async listOpen(workspaceId: string, limit: number): Promise<OpenWebhookOutage[]> {
        const rows = await this.prisma.webhookOutage.findMany({
            // Webhook retiré du lien ou adresse désactivée : la panne n'a plus d'objet.
            where: { workspaceId, endedAt: null, OR: [{ endpointId: null, link: { webhookUrl: { not: null } } }, { endpoint: { enabled: true } }] },
            include: { link: { select: { code: true } }, endpoint: { select: { url: true } } },
            orderBy: { startedAt: "desc" },
            take: limit,
        });
        return rows.map(({ link, endpoint, ...o }) => ({ ...o, code: link?.code ?? null, endpointHost: endpoint ? hostOf(endpoint.url) : null }));
    }
}
