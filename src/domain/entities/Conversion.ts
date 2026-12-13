export enum ConversionType {
    LEAD = "LEAD",
    SALE = "SALE",
    CUSTOM = "CUSTOM",
}

export type Conversion = {
    id: string;
    linkId: string;
    clickId: string;
    type: ConversionType;
    name: string | null;
    /** Unités mineures (centimes). */
    amount: number | null;
    currency: string | null;
    externalId: string | null;
    metadata: Record<string, unknown> | null;
    createdAt: Date;
};
