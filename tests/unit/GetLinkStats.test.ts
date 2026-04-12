import { GetLinkStatsUseCase } from "../../src/application/use-cases/link/GetLinkStats";
import { ClickEvent } from "../../src/domain/entities/ClickEvent";
import { Link, LinkState } from "../../src/domain/entities/Link";
import { DeliveryStatus, WebhookDelivery } from "../../src/domain/entities/WebhookDelivery";
import type { IClickRepository } from "../../src/domain/repositories/IClickRepository";
import type { ILinkRepository } from "../../src/domain/repositories/ILinkRepository";
import type { IWebhookRepository } from "../../src/domain/repositories/IWebhookRepository";

describe("GetLinkStatsUseCase", () => {
    let linkRepository: jest.Mocked<ILinkRepository>;
    let clickRepository: jest.Mocked<IClickRepository>;
    let webhookRepository: jest.Mocked<IWebhookRepository>;
    let useCase: GetLinkStatsUseCase;

    beforeEach(() => {
        linkRepository = {
            createLink: jest.fn(),
            findById: jest.fn(),
            findByCode: jest.fn(),
            updateLink: jest.fn(),
            deleteLink: jest.fn(),
            findAll: jest.fn(),
            updateStatus: jest.fn(),
        };
        clickRepository = {
            create: jest.fn(),
            countByLinkId: jest.fn(),
            findByLinkId: jest.fn(),
        };
        webhookRepository = {
            getStatsByLinkId: jest.fn(),
            findRecentByLinkId: jest.fn(),
            findRecentSummariesByLinkId: jest.fn(),
        };
        useCase = new GetLinkStatsUseCase(linkRepository, clickRepository, webhookRepository);
    });

    it("retourne les stats du lien avec les compteurs de clics et webhooks", async () => {
        const link = new Link({
            id: "link-1",
            code: "RzLR7MGC",
            targetUrl: "https://example.com",
            expiresAt: null,
            maxClicks: 10,
            webhookUrl: "https://hooks.example.com",
            webhookSecret: "secret",
            status: LinkState.ACTIVE,
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
        });

        const click1 = new ClickEvent({
            id: "click-1",
            linkId: link.id,
            ip: "127.0.0.1",
            userAgent: "ua",
            clickedAt: new Date("2026-01-01T10:00:00.000Z"),
        });
        const click2 = new ClickEvent({
            id: "click-2",
            linkId: link.id,
            ip: "127.0.0.1",
            userAgent: "ua",
            clickedAt: new Date("2026-01-01T11:00:00.000Z"),
        });

        linkRepository.findById.mockResolvedValue(link);
        clickRepository.countByLinkId.mockResolvedValue(2);
        clickRepository.findByLinkId.mockResolvedValue([click1, click2]);
        webhookRepository.getStatsByLinkId.mockResolvedValue({
            total: 3,
            delivered: 2,
            failed: 1,
            pending: 0,
            lastDeliveryAt: new Date("2026-01-01T11:00:00.000Z"),
        });
        webhookRepository.findRecentSummariesByLinkId.mockResolvedValue([
            {
                id: "d1",
                clickId: "click-2",
                status: DeliveryStatus.DELIVERED,
                attempts: 1,
                createdAt: new Date("2026-01-01T11:00:00.000Z"),
            },
        ]);
        webhookRepository.findRecentByLinkId.mockResolvedValue([
            new WebhookDelivery({
                id: "d1",
                linkId: link.id,
                clickId: "click-2",
                payload: {},
                status: DeliveryStatus.DELIVERED,
                attempts: 1,
                createdAt: new Date("2026-01-01T11:00:00.000Z"),
            }),
        ]);

        const stats = await useCase.execute({ linkId: link.id });

        expect(stats.clicks.total).toBe(2);
        expect(stats.link.clicksRemaining).toBe(8);
        expect(stats.clicks.lastClickedAt?.toISOString()).toBe("2026-01-01T11:00:00.000Z");
        expect(stats.webhooks.deliveries.delivered).toBe(2);
        expect(stats.webhooks.configured).toBe(true);
    });
});
