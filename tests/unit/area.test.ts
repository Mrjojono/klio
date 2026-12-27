import { describe, expect, it } from "bun:test";
import { inArea, parseArea } from "../../src/domain/area";
import { csvCell } from "../../src/interface/http/csv";

describe("zone de carte", () => {
    it("lit une zone, refuse le reste", () => {
        expect(parseArea("-1,5;2,5.5;2,7")).toEqual([[-1, 5], [2, 5.5], [2, 7]]);
        for (const bad of ["", "1,1;2,2", "1,1;2,2;181,0", "1,1;2,2;0,91", "1,1;2,2;a,b", "1,1;2,2;3,3)'::x", Array(65).fill("1,1").join(";")]) expect(parseArea(bad)).toBeNull();
    });
    it("suit le contour, pas le rectangle englobant", () => {
        const l = parseArea("0,0;4,0;4,1;1,1;1,4;0,4")!;
        expect(inArea([0.5, 3], l)).toBe(true);
        expect(inArea([3, 3], l)).toBe(false);
    });
    it("un nombre négatif reste un nombre dans un CSV, une formule est neutralisée", () => {
        expect(csvCell(-0.2)).toBe("-0.2");
        expect(csvCell("-1+1")).toBe("'-1+1");
    });
});
