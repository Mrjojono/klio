import type { IClickRepository } from "../../../domain/repositories/IClickRepository";
import type { ILinkRepository } from "../../../domain/repositories/ILinkRepository";
import type { IWebhookRepository } from "../../../domain/repositories/IWebhookRepository";

type GetLinkStatsInput = {
    linkId: string;
    recentWebhookLimit?: number;
};

export type GetLinkStatsOutput = {
    link: {
        id: string;
        code: string;
        targetUrl: string;
        status: string;
        expiresAt: Date | null | undefined;
        maxClicks: number | null;
        clicksRemaining: number | null;
        webhookConfigured: boolean;
    };
    clicks: {
        total: number;
        lastClickedAt: Date | null;
    };
    webhooks: {
        configured: boolean;
        deliveries: {
            total: number;
            delivered: number;
            failed: number;
            pending: number;
            lastDeliveryAt: Date | null;
        };
        recentDeliveries: Array<{
            id: string;
            clickId: string;
            status: string;
            attempts: number;
            createdAt: Date;
        }>;
    };
};

export class GetLinkStatsUseCase {
    constructor(
        private linkRepository: ILinkRepository,
        private clickRepository: IClickRepository,
        private webhookRepository: IWebhookRepository,
    ) {}

    async execute(input: GetLinkStatsInput): Promise<GetLinkStatsOutput> {
        const link = await this.linkRepository.findById(input.linkId);
        if (!link) {
            throw new Error("LINK_NOT_FOUND");
        }

        const [clickTotal, clicks, webhookStats, recentDeliveries] = await Promise.all([
            this.clickRepository.countByLinkId(link.id),
            this.clickRepository.findByLinkId(link.id),
            this.webhookRepository.getStatsByLinkId(link.id),
            this.webhookRepository.findRecentSummariesByLinkId(
                link.id,
                input.recentWebhookLimit ?? 10,
            ),
        ]);

        const lastClickedAt = clicks.at(-1)?.clickedAt ?? null;
        const webhookConfigured = Boolean(link.WebhookUrl && link.WebhookSecret);

        return {
            link: {
                id: link.id,
                code: link.code,
                targetUrl: link.targetUrl,
                status: link.status,
                expiresAt: link.expiresAt,
                maxClicks: link.maxClicks,
                clicksRemaining:
                    link.maxClicks == null ? null : Math.max(link.maxClicks - clickTotal, 0),
                webhookConfigured,
            },
            clicks: {
                total: clickTotal,
                lastClickedAt,
            },
            webhooks: {
                configured: webhookConfigured,
                deliveries: webhookStats,
                recentDeliveries: recentDeliveries.map((delivery) => ({
                    ...delivery,
                    status: delivery.status,
                })),
            },
        };
    }
}
