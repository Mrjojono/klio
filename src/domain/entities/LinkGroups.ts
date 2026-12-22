/** Dossier de liens : classement simple, un lien est dans un dossier au plus. */
export type LinkFolder = {
    id: string;
    workspaceId: string;
    name: string;
    createdAt: Date;
};

/**
 * Campagne marketing : regroupe des liens pour comparer leurs résultats (un lien peut être
 * dans plusieurs campagnes). À ne pas confondre avec PhishingCampaign (sensibilisation).
 */
export type MarketingCampaign = {
    id: string;
    workspaceId: string;
    name: string;
    description: string | null;
    startsAt: Date | null;
    endsAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
};

export type WithLinkCount<T> = T & { linkCount: number };
