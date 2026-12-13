export type Utm = {
    source?: string;
    medium?: string;
    campaign?: string;
    term?: string;
    content?: string;
};

/** Ajoute des paramètres à une URL. `override=false` ne remplace pas ceux déjà présents. */
export function withParams(
    rawUrl: string,
    params: Record<string, string | undefined>,
    override = true,
): string {
    const url = new URL(rawUrl);
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined) continue;
        if (!override && url.searchParams.has(key)) continue;
        url.searchParams.set(key, value);
    }
    return url.toString();
}

export function withUtm(rawUrl: string, utm: Utm | undefined): string {
    if (!utm) return rawUrl;
    return withParams(rawUrl, {
        utm_source: utm.source,
        utm_medium: utm.medium,
        utm_campaign: utm.campaign,
        utm_term: utm.term,
        utm_content: utm.content,
    });
}

export function hostOf(rawUrl: string | null | undefined): string | null {
    if (!rawUrl) return null;
    try {
        return new URL(rawUrl).hostname || null;
    } catch {
        return null;
    }
}
