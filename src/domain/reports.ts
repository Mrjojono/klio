/** Rapports envoyés par e-mail (ADR-018) : périodes calendaires dans le fuseau choisi. */
import { localDay, startOfDay } from "../shared/timeZone";

export const REPORT_FREQUENCIES = ["WEEKLY", "MONTHLY"] as const;
export type ReportFrequency = (typeof REPORT_FREQUENCIES)[number];

/** Limite technique : la liste tient sur un écran et l'envoi reste borné. */
export const MAX_SCHEDULES_PER_WORKSPACE = 20;

export type ReportSchedule = {
    id: string;
    workspaceId: string;
    /** Au plus l'un des deux ; aucun : tout le workspace. */
    campaignId: string | null;
    folderId: string | null;
    frequency: ReportFrequency;
    timeZone: string;
    /** Heure locale d'envoi (0-23). */
    sendHour: number;
    /** Membres du workspace : jamais d'adresse libre. */
    recipientUserIds: string[];
    nextRunAt: Date;
    lastSentAt: Date | null;
    lastError: string | null;
    createdAt: Date;
};

const DAY_MS = 86_400_000;
/** Les dates locales sont manipulées comme des jours UTC, puis replacées dans le fuseau. */
const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
const asDay = (date: Date) => date.toISOString().slice(0, 10);

/** Lundi de la semaine, ou premier du mois, contenant ce jour. */
function periodStart(day: string, frequency: ReportFrequency): Date {
    const d = asDate(day);
    if (frequency === "MONTHLY") d.setUTCDate(1);
    else d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d;
}

function shift(start: Date, frequency: ReportFrequency, steps: number): Date {
    const d = new Date(start);
    if (frequency === "MONTHLY") d.setUTCMonth(d.getUTCMonth() + steps);
    else d.setUTCDate(d.getUTCDate() + 7 * steps);
    return d;
}

/** Prochain lundi (ou premier du mois) à l'heure d'envoi, strictement après `after`. */
export function nextRun(frequency: ReportFrequency, after: Date, timeZone: string, sendHour: number): Date {
    let start = periodStart(localDay(after, timeZone), frequency);
    for (;;) {
        const run = new Date(startOfDay(asDay(start), timeZone).getTime() + sendHour * 3_600_000);
        if (run > after) return run;
        start = shift(start, frequency, 1);
    }
}

/** La semaine ou le mois complet précédant l'envoi ; `to` exclu. */
export function reportPeriod(frequency: ReportFrequency, sentAt: Date, timeZone: string) {
    const end = periodStart(localDay(sentAt, timeZone), frequency);
    const start = shift(end, frequency, -1);
    return {
        from: startOfDay(asDay(start), timeZone),
        to: startOfDay(asDay(end), timeZone),
        /** Jours locaux, bornes incluses : ceux de la page de rapport. */
        firstDay: asDay(start),
        lastDay: asDay(new Date(end.getTime() - DAY_MS)),
    };
}
