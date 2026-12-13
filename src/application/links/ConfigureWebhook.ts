import type { Link } from "../../domain/entities/Link";
import type { ILinkRepository } from "../../domain/repositories";
import type { IWebhookUrlPolicy } from "../../domain/services";
import { generateWebhookSecret } from "./CreateLink";
import { resolveLink } from "./resolveLink";

export class ConfigureWebhookUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly policy: IWebhookUrlPolicy,
    ) {}

    async set(
        ref: string,
        url: string,
        secret?: string | null,
    ): Promise<{ link: Link; generatedSecret: string | null }> {
        const link = await resolveLink(this.links, ref);
        await this.policy.assertAllowed(url);

        const generatedSecret = secret ? null : generateWebhookSecret();
        const updated = await this.links.update(
            link.with({ webhookUrl: url, webhookSecret: secret || generatedSecret }),
        );
        return { link: updated, generatedSecret };
    }

    async remove(ref: string): Promise<Link> {
        const link = await resolveLink(this.links, ref);
        return this.links.update(link.with({ webhookUrl: null, webhookSecret: null }));
    }
}
