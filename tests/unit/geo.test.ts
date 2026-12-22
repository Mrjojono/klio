import { describe, expect, it } from "bun:test";
import { coordinates } from "../../src/infrastructure/geo/geolocators";

describe("coordinates", () => {
    it("arrondit à 0,1° : jamais plus précis qu'une ville", () => {
        expect(coordinates(48.85661, 2.35222)).toEqual({ latitude: 48.9, longitude: 2.4 });
        expect(coordinates(-0.01, -0.04)).toEqual({ latitude: 0, longitude: 0 });
    });
    it("refuse une position incomplète", () => {
        for (const [a, b] of [[undefined, 2], [48, undefined], [NaN, 2]] as const) expect(coordinates(a, b)).toEqual({ latitude: null, longitude: null });
    });
});
