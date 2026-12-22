import type { IClickRollups } from "../../domain/analytics";

const DAY_MS = 86_400_000;

/**
 * Tient à jour les agrégats quotidiens : recalcule le jour en cours et la veille (clics
 * enrichis en retard, jour qui vient de se terminer). Idempotent.
 */
export class RollupClicksUseCase {
    constructor(private readonly rollups: IClickRollups) {}

    async execute(now = new Date()) {
        const days = [new Date(now.getTime() - DAY_MS), now];
        for (const day of days) await this.rollups.rebuildDay(day);
        return { days: days.map((d) => d.toISOString().slice(0, 10)) };
    }
}
