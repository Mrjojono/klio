import { describe, expect, it } from "bun:test";
import { isSpike, usualClicks } from "../../src/domain/clickSpikes";

const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h));

describe("pics de clics", () => {
    const s = { factor: 10, minClicks: 100 };

    it("moyenne par fenêtre de dix minutes", () => {
        expect(usualClicks(600, at(0), at(10))).toBe(10);
        // Lien tout neuf : pas de division par zéro.
        expect(usualClicks(0, at(0), at(0))).toBe(0);
        expect(usualClicks(5, at(1), at(0))).toBe(5);
    });

    it("exige le minimum et le multiple du trafic habituel", () => {
        expect(isSpike(99, 0, s)).toBe(false);
        expect(isSpike(100, 0, s)).toBe(true);
        expect(isSpike(400, 50, s)).toBe(false);
        expect(isSpike(500, 50, s)).toBe(true);
    });
});
