/** Pics de clics anormaux (ADR-013) : un signal à examiner, jamais un blocage ni une accusation. */

export const SPIKE_WINDOW_MS = 10 * 60_000;
/** Un pic se referme après une heure sous le seuil : un trafic en dents de scie ne donne qu'une alerte. */
export const SPIKE_QUIET_MS = 60 * 60_000;

export type ClickAlertSettings = {
    enabled: boolean;
    /** Combien de fois le trafic habituel. */
    factor: number;
    /** En dessous de ce nombre de clics en dix minutes, jamais d'alerte. */
    minClicks: number;
    emailAdmins: boolean;
};

export type ClickSpike = {
    id: string;
    workspaceId: string;
    linkId: string;
    startedAt: Date;
    lastSeenAt: Date;
    /** Null tant que le pic dure. */
    endedAt: Date | null;
    /** Plus forte fenêtre de dix minutes. */
    peakClicks: number;
    peakBotClicks: number;
    /** Moyenne par dix minutes avant le pic. */
    usualClicks: number;
    topCountry: string | null;
    topReferer: string | null;
    topNetwork: string | null;
    reviewedAt: Date | null;
    reviewedByUserId: string | null;
};
export type ClickSpikeView = ClickSpike & { link: { code: string; title: string | null; targetUrl: string } };

/** Lien actif sur la fenêtre, avec son trafic des jours précédents. */
export type SpikeCandidate = {
    linkId: string;
    workspaceId: string;
    clicks: number;
    botClicks: number;
    previousClicks: number;
    /** Début de la période de comparaison : sept jours au plus, ou la création du lien. */
    previousSince: Date;
    settings: ClickAlertSettings;
};

/** Moyenne de clics par fenêtre avant `windowStart`. */
export function usualClicks(previousClicks: number, previousSince: Date, windowStart: Date): number {
    const windows = Math.max(1, (windowStart.getTime() - previousSince.getTime()) / SPIKE_WINDOW_MS);
    return previousClicks / windows;
}

/** Un lien presque inactif est comparé à un clic par fenêtre : `minClicks` décide alors seul. */
export function isSpike(clicks: number, usual: number, s: Pick<ClickAlertSettings, "factor" | "minClicks">): boolean {
    return clicks >= Math.max(s.minClicks, s.factor * Math.max(usual, 1));
}
