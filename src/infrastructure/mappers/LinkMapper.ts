import { Link, LinkState, type LinkProps } from "../../domain/entities/Link";

export class LinkMapper {
    static toDomain(prismaLink: any): Link {
        const props: LinkProps = {
            id: prismaLink.id,
            code: prismaLink.code,
            targetUrl: prismaLink.targetUrl,
            expiresAt: prismaLink.expiresAt,
            maxClicks: prismaLink.maxClicks,
            webhookUrl: prismaLink.webhookUrl,
            webhookSecret: prismaLink.webhookSecret,
            status: prismaLink.status as LinkState,
            createdAt: prismaLink.createdAt,
        };

        return new Link(props);
    }

    static toPrisma(link: Link) {
        return {
            id: link.id,
            code: link.code,
            targetUrl: link.targetUrl,
            expiresAt: link.expiresAt,
            maxClicks: link.maxClicks,
            webhookUrl: link.WebhookUrl,
            webhookSecret: link.WebhookSecret,
            status: link.status,
            createdAt: link.createdAt,
        };
    }
}