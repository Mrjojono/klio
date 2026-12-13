export type ClickEvent = {
    id: string;
    linkId: string;
    ip: string | null;
    ipHash: string | null;
    country: string | null;
    countryCode: string | null;
    city: string | null;
    userAgent: string;
    browser: string | null;
    os: string | null;
    device: string | null;
    referer: string | null;
    refererHost: string | null;
    isBot: boolean;
    destinationUrl: string | null;
    variant: string | null;
    clickedAt: Date;
    enrichedAt: Date | null;
    anchorId: string | null;
    leafIndex: number | null;
    leafHash: string | null;
};

export type NewClickEvent = Omit<
    ClickEvent,
    "enrichedAt" | "anchorId" | "leafIndex" | "leafHash"
> & { enrichedAt?: Date | null };
