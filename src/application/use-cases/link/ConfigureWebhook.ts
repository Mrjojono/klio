import type { ILinkRepository } from "../../../domain/repositories/ILinkRepository";
import type { Link } from "../../../domain/entities/Link";

type ConfigureWebhookInput = {
    linkId: string;
    webhookUrl: string | null;
    webhookSecret: string | null;
};

export class ConfigureWebhookUseCase {
    constructor(private linkRepository: ILinkRepository) {}

    async execute(input: ConfigureWebhookInput): Promise<Link> {
        const existing = await this.linkRepository.findById(input.linkId);
        if (!existing) {
            throw new Error("LINK_NOT_FOUND");
        }

        const updated = existing.cloneWith({
            webhookUrl: input.webhookUrl,
            webhookSecret: input.webhookSecret,
        });

        return this.linkRepository.updateLink(existing.id, updated);
    }
}
