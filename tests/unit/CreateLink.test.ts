import { CreateLinkUseCase } from "../../src/application/use-cases/link/CreateLink.ts";
import { Link, LinkState } from "../../src/domain/entities/Link";
import type { ILinkRepository } from "../../src/domain/repositories/ILinkRepository";

describe("CreateLinkUseCase", () => {
    let linkRepository: jest.Mocked<ILinkRepository>;
    let useCase: CreateLinkUseCase;

    beforeEach(() => {
        // mock du repo
        linkRepository = {
            createLink: jest.fn(),
            findByCode: jest.fn(),
            // autres méthodes si ton interface en a plus...
        } as any;

        useCase = new CreateLinkUseCase(linkRepository);
    });

    it("crée un lien avec un code unique et renvoie le Link", async () => {
        // arrange
        const input = {
            targetUrl: "https://example.com",
            expiresAt: null,
            maxClicks: 5,
            webhookUrl: null,
            webhookSecret: null,
        };

        // findByCode renvoie toujours null => pas de collision
        linkRepository.findByCode.mockResolvedValue(null);

        // on mock la réponse de createLink
        linkRepository.createLink.mockImplementation(async (link: Link) => link);

        // act
        const link = await useCase.execute(input);

        // assert
        expect(link.id).toBeDefined();
        expect(link.code).toHaveLength(8);
        expect(link.targetUrl).toBe(input.targetUrl);
        expect(link.status).toBe(LinkState.ACTIVE);

        expect(linkRepository.findByCode).toHaveBeenCalled();
        expect(linkRepository.createLink).toHaveBeenCalledWith(expect.any(Link));
    });

    it("relance le générateur si le code existe déjà", async () => {
        const input = { targetUrl: "https://example.com" };

        // 1er appel -> collision, 2ème -> libre
        linkRepository.findByCode
            .mockResolvedValueOnce({} as any) // collision
            .mockResolvedValueOnce(null);     // libre

        linkRepository.createLink.mockImplementation(async (link: Link) => link);

        const link = await useCase.execute(input as any);

        // findByCode doit être appelé au moins 2 fois
        expect(linkRepository.findByCode).toHaveBeenCalledTimes(2);
        expect(link.code).toHaveLength(8);
    });

    it("applique maxClicks=10 si non fourni", async () => {
        const input = { targetUrl: "https://example.com" };

        linkRepository.findByCode.mockResolvedValue(null);
        linkRepository.createLink.mockImplementation(async (link: Link) => link);

        const link = await useCase.execute(input as any);

        expect(link.maxClicks).toBe(10);
    });
});
