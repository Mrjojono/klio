import { describe, expect, it } from "bun:test";
import { nextRun, reportPeriod } from "../../src/domain/reports";

const iso = (d: Date) => d.toISOString();

describe("rapports planifiés : dates", () => {
    it("hebdomadaire : le lundi à l'heure locale, semaine précédente complète", () => {
        // Jeudi 24 décembre 2026.
        const next = nextRun("WEEKLY", new Date("2026-12-24T10:00:00Z"), "Europe/Paris", 7);
        expect(iso(next)).toBe("2026-12-28T06:00:00.000Z");
        expect(reportPeriod("WEEKLY", next, "Europe/Paris")).toMatchObject({ firstDay: "2026-12-21", lastDay: "2026-12-27" });
        expect(iso(reportPeriod("WEEKLY", next, "Europe/Paris").from)).toBe("2026-12-20T23:00:00.000Z");
        // Le jour même, avant l'heure : ce lundi ; après : le suivant.
        expect(iso(nextRun("WEEKLY", new Date("2026-12-28T05:00:00Z"), "Europe/Paris", 7))).toBe("2026-12-28T06:00:00.000Z");
        expect(iso(nextRun("WEEKLY", next, "Europe/Paris", 7))).toBe("2027-01-04T06:00:00.000Z");
    });

    it("mensuel : le premier du mois, mois précédent complet", () => {
        const next = nextRun("MONTHLY", new Date("2026-12-24T10:00:00Z"), "Africa/Lome", 7);
        expect(iso(next)).toBe("2027-01-01T07:00:00.000Z");
        expect(reportPeriod("MONTHLY", next, "Africa/Lome")).toMatchObject({ firstDay: "2026-12-01", lastDay: "2026-12-31" });
    });
});
