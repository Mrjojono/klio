/** Jours calendaires dans un fuseau IANA (« Europe/Paris »), sans dépendance. « UTC » par défaut. */

const NAME = /^[A-Za-z]+(\/[A-Za-z0-9_+-]+)*$/;
const formats = new Map<string, Intl.DateTimeFormat>();

function format(timeZone: string): Intl.DateTimeFormat {
    let f = formats.get(timeZone);
    if (!f) {
        f = new Intl.DateTimeFormat("en-CA", {
            timeZone,
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
        });
        formats.set(timeZone, f);
    }
    return f;
}

/** Les décalages (« +05:00 ») sont refusés : PostgreSQL en inverse le signe. */
export function isTimeZone(value: string): boolean {
    if (!NAME.test(value)) return false;
    try {
        format(value);
        return true;
    } catch {
        return false;
    }
}

/** Heure affichée dans le fuseau, exprimée comme si elle était en UTC. */
function wallClock(instant: number, timeZone: string): number {
    const p = Object.fromEntries(format(timeZone).formatToParts(instant).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second);
}

/** Jour (« AAAA-MM-JJ ») d'un instant, vu du fuseau. */
export function localDay(date: Date, timeZone: string): string {
    return new Date(wallClock(date.getTime(), timeZone)).toISOString().slice(0, 10);
}

/** Instant où commence ce jour dans le fuseau (deux passes : changement d'heure compris). */
export function startOfDay(day: string, timeZone: string): Date {
    const midnight = Date.parse(`${day}T00:00:00Z`);
    const offset = (at: number) => wallClock(at, timeZone) - at;
    const guess = midnight - offset(midnight);
    return new Date(midnight - offset(guess));
}
