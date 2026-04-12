import { ConfigureWebhookUseCase } from "../../src/application/use-cases/link/ConfigureWebhook";
import { Link, LinkState, type LinkProps } from "../../src/domain/entities/Link";
import type { ILinkRepository } from "../../src/domain/repositories/ILinkRepository";

function makeLink(overrides: Partial<LinkProps> = {}): Link {
    return new Link({
        id: "link-1",
        code: "abc12345",
        targetUrl: "https://example.com",
        expiresAt: null,
        maxClicks: 10,
        webhookUrl: null,
        webhookSecret: null,
        status: LinkState.ACTIVE,
        createdAt: new Date(),
        ...overrides,
    });
}

describe("ConfigureWebhookUseCase", () => {
    let linkRepository: jest.Mocked<ILinkRepository>;
    let useCase: ConfigureWebhookUseCase;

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
        useCase = new ConfigureWebhookUseCase(linkRepository);
    });

    it("configure le webhook du lien", async () => {
        const existing = makeLink();
        linkRepository.findById.mockResolvedValue(existing);
        linkRepository.updateLink.mockImplementation(async (_id, link) => link);

        const result = await useCase.execute({
            linkId: existing.id,
            webhookUrl: "https://hooks.example.com/receiver",
            webhookSecret: "secret",
        });

        expect(result.WebhookUrl).toBe("https://hooks.example.com/receiver");
        expect(result.WebhookSecret).toBe("secret");
        expect(linkRepository.updateLink).toHaveBeenCalledTimes(1);
    });

    it("retourne LINK_NOT_FOUND si le lien n'existe pas", async () => {
        linkRepository.findById.mockResolvedValue(null);

        await expect(
            useCase.execute({
                linkId: "missing",
                webhookUrl: "https://hooks.example.com/receiver",
                webhookSecret: "secret",
            }),
        ).rejects.toThrow("LINK_NOT_FOUND");
    });
});
