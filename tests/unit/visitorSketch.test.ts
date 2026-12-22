import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { SKETCH_REGISTERS, estimateVisitors } from "../../src/shared/visitorSketch";

/** Même calcul que la fonction SQL visitor_sketch_entry : registre (11 bits), puis rang. */
function sketch(visitors: Iterable<string>) {
    const registers = new Map<number, number>();
    for (const v of visitors) {
        const bits = BigInt(`0x${createHash("md5").update(v).digest("hex").slice(0, 16)}`).toString(2).padStart(64, "0");
        const register = parseInt(bits.slice(0, 11), 2);
        const rank = bits.slice(11).indexOf("1") + 1 || 54;
        registers.set(register, Math.max(registers.get(register) ?? 0, rank));
    }
    return estimateVisitors(registers.size, [...registers.values()].reduce((sum, r) => sum + 2 ** -r, 0));
}
const visitors = (n: number) => Array.from({ length: n }, (_, i) => `visitor-${i}`);

describe("estimation des visiteurs uniques", () => {
    it("vide : zéro", () => expect(estimateVisitors(0, 0)).toBe(0));

    it("reste à moins de 7 % (3 erreurs types) du compte exact", () => {
        for (const n of [10, 100, 1_000, 5_000, 20_000, 100_000]) {
            expect(Math.abs(sketch(visitors(n)) - n) / n).toBeLessThan(0.07);
        }
    });

    it("un visiteur revu ne compte pas deux fois", () => {
        expect(sketch([...visitors(500), ...visitors(500)])).toBe(sketch(visitors(500)));
    });

    it("tous les registres remplis : estimation finie", () => {
        expect(Number.isFinite(estimateVisitors(SKETCH_REGISTERS, SKETCH_REGISTERS / 4))).toBe(true);
    });
});
