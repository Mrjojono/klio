
export type ClickEventProps = {
    id: string;
    linkId: string;
    ip: string;
    country?: string | null;
    city?: string | null;
    userAgent: string;
    referer?: string | null;
    clickedAt?: Date;
};

export class ClickEvent {
    id: string;
    linkId: string;
    ip: string;
    country: string | null;
    city: string | null;
    userAgent: string;
    referer: string | null;
    clickedAt: Date;

    constructor(props: ClickEventProps) {
        this.id = props.id;
        this.linkId = props.linkId;
        this.ip = props.ip;
        this.country = props.country ?? null;
        this.city = props.city ?? null;
        this.userAgent = props.userAgent;
        this.referer = props.referer ?? null;
        this.clickedAt = props.clickedAt ?? new Date();
    }
}