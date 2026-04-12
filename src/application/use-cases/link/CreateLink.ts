// application/use-cases/Link/CreateLinkUseCase.ts
import { randomUUID, randomBytes } from "crypto";
import { Link, LinkState, type LinkProps } from "../../../domain/entities/Link";
import type { ILinkRepository } from "../../../domain/repositories/ILinkRepository";

const CODE_ALPHABET =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

function randomString(length: number, alphabet: string = CODE_ALPHABET): string {
    const bytes = randomBytes(length) ;
    const base = alphabet.length;
    let result = "";

    for (let i = 0; i < length; i++) {
        // @ts-ignore
        const index = bytes[i] % base;
        result += alphabet[index];
    }

    return result;
}

type CreateLinkInput = {
    targetUrl: string;
    //userId?: string;
    expiresAt?: Date | null;
    maxClicks?: number | null;
    webhookUrl?: string | null;
    webhookSecret?: string | null;
};

export class CreateLinkUseCase {
    constructor(private linkRepository: ILinkRepository) {}

    async execute(input: CreateLinkInput): Promise<Link> {
        const code = await this.generateUniqueCode(8); // 8 chars

        const props: LinkProps = {
            id: randomUUID(),
            code,
            targetUrl: input.targetUrl,
            //userId: input.userId ?? null,
            expiresAt: input.expiresAt ?? null,
            maxClicks: input.maxClicks ?? null,
            webhookUrl: input.webhookUrl ?? null,
            webhookSecret: input.webhookSecret ?? null,
            status: LinkState.ACTIVE,
            createdAt: new Date(),
        };

        const link = new Link(props);
        return await this.linkRepository.createLink(link);
    }

    private async generateUniqueCode(length = 8): Promise<string> {
        const maxAttempts = 10;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const code = randomString(length);

            const existing = await this.linkRepository.findByCode(code);
            if (!existing) {
                return code;
            }
        }

        throw new Error("Unable to generate a unique code after several attempts");
    }
}