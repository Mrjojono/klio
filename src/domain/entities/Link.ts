enum LinkState {
    ACTIVE = "ACTIVE",
    EXPIRED = "EXPIRED",
    DISABLED = "DISABLED",
}
type LinkProps = {
    id: string;
    code: string;
    targetUrl: string;
    expiresAt?: Date | null;
    maxClicks: number | null;
    webhookUrl?: string | null;
    webhookSecret?: string | null;
    status: LinkState;
    createdAt?: Date;
};

class Link {
    id: string;
    code: string;
    targetUrl: string;
    expiresAt?: Date | null;
    maxClicks: number | null;
    WebhookUrl?: string | null;
    WebhookSecret?: string | null;
    status: LinkState;
    createdAt: Date;

    constructor(props: LinkProps) {
        this.id = props.id;
        this.code = props.code;
        this.targetUrl = props.targetUrl;
        this.expiresAt = props.expiresAt ;
        this.maxClicks = props.maxClicks;
        this.WebhookUrl = props.webhookUrl;
        this.WebhookSecret = props.webhookSecret;
        this.status = props.status;
        this.createdAt = props.createdAt ? new Date(props.createdAt) : new Date();
    }

    cloneWith(partial: Partial<LinkProps>): Link {
        return new Link({
            id: this.id,
            code: this.code,
            targetUrl: partial.targetUrl ?? this.targetUrl,
            expiresAt: partial.expiresAt ?? this.expiresAt,
            maxClicks: partial.maxClicks ?? this.maxClicks,
            webhookUrl: partial.webhookUrl ?? this.WebhookUrl,
            webhookSecret: partial.webhookSecret ?? this.WebhookSecret,
            status: partial.status ?? this.status,
            createdAt: this.createdAt,
            // + autres champs si tu en ajoutes
        });
    }
}

export {Link, LinkState};
export type { LinkProps };
