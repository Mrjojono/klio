import { describe, expect, it } from "bun:test";
import { gzipSync, deflateRawSync } from "node:zlib";
import type { CityResponse } from "maxmind";
import { cityName, combineGuesses, type GeoGuess, type GeoSource } from "../../src/domain/geo";
import { mmdbFrom } from "../../src/infrastructure/geo/archives";
import { coordinates, guessOf, LocalGeoLocator, sourceOf } from "../../src/infrastructure/geo/geolocators";

describe("coordinates", () => {
    it("arrondit à 0,1° : jamais plus précis qu'une ville", () => {
        expect(coordinates(48.85661, 2.35222)).toEqual({ latitude: 48.9, longitude: 2.4 });
        expect(coordinates(-0.01, -0.04)).toEqual({ latitude: 0, longitude: 0 });
    });
    it("refuse une position incomplète", () => {
        for (const [a, b] of [[undefined, 2], [48, undefined], [NaN, 2]] as const) expect(coordinates(a, b)).toEqual({ latitude: null, longitude: null });
    });
});

const CITIES = { Lomé: ["TG", "Togo", 6.1, 1.2], Tsévié: ["TG", "Togo", 6.4, 1.2], Kara: ["TG", "Togo", 9.6, 1.2], Accra: ["GH", "Ghana", 5.6, -0.2] } as const;
const says = (source: GeoSource, name: keyof typeof CITIES, radiusKm: number | null = null): GeoGuess => {
    const [countryCode, country, latitude, longitude] = CITIES[name];
    return { source, countryCode, country, region: null, city: name, latitude, longitude, timezone: null, radiusKm };
};

describe("nom de ville", () => {
    it("retire le quartier, garde le reste", () => {
        expect(["Accra (Osu Klottey)", "Lomé", "Saint-Denis", " (x)", "", null].map(cityName)).toEqual(["Accra", "Lomé", "Saint-Denis", null, null, null]);
    });
});

describe("plusieurs bases d'adresses IP", () => {
    it("retient la ville du plus grand nombre et garde chaque réponse", () => {
        const r = combineGuesses([says("dbip", "Kara"), says("geolite2", "Lomé", 20), says("ip2location", "Tsévié")], "isp");
        expect(r).toMatchObject({ city: "Lomé", countryCode: "TG", cityRisk: "medium" });
        expect(r.guesses).toEqual({ dbip: [9.6, 1.2], geolite2: [6.1, 1.2], ip2location: [6.4, 1.2] });
    });
    it("pays à la majorité : une base isolée ne place pas la ville ailleurs", () => {
        expect(combineGuesses([says("dbip", "Accra"), says("geolite2", "Lomé"), says("ip2location", "Lomé")], "isp")).toMatchObject({ countryCode: "TG", city: "Lomé" });
    });
    it("sans majorité, la première base l'emporte et le risque est élevé", () => {
        expect(combineGuesses([says("dbip", "Kara"), says("geolite2", "Lomé")], "isp")).toMatchObject({ city: "Kara", cityRisk: "high" });
    });
    it("risque faible seulement si toutes s'accordent avec un petit rayon annoncé, sur réseau fixe", () => {
        const agree = (radius: number | null) => [says("dbip", "Lomé"), says("geolite2", "Lomé", radius)];
        const risk = (g: GeoGuess[], network: "isp" | "mobile" | null) => combineGuesses(g, network).cityRisk;
        expect(risk(agree(20), "isp")).toBe("low");
        expect(risk(agree(100), "isp")).toBe("medium");
        expect(risk(agree(500), "isp")).toBe("high");
        expect(risk(agree(null), "isp")).toBe("medium");
        expect(risk(agree(20), "mobile")).toBe("high");
        expect(risk([says("dbip", "Lomé")], "isp")).toBe("medium");
    });
    it("rien à dire sans réponse, pays seul sans ville", () => {
        expect(combineGuesses([], null)).toMatchObject({ countryCode: null, city: null, cityRisk: null, guesses: null });
        const country = { ...says("dbip", "Lomé"), city: null, latitude: null, longitude: null };
        expect(combineGuesses([country], "isp")).toMatchObject({ countryCode: "TG", city: null, cityRisk: null, guesses: null });
    });
    it("lit le format commun, reconnaît la base, ignore un faux fuseau", async () => {
        const answer = (city: string, tz: string) => ({ country: { iso_code: "GH", names: { en: "Ghana" } }, city: { names: { en: city } }, location: { latitude: 5.56, longitude: -0.2, time_zone: tz } }) as unknown as CityResponse;
        expect(guessOf("ip2location", answer("Accra", "+00:00"))).toMatchObject({ city: "Accra", latitude: 5.6, timezone: null });
        expect(["DBIP-City-Lite", "GeoLite2-City", "IP2LITE-Geo-DB11"].map(sourceOf)).toEqual(["dbip", "geolite2", "ip2location"]);
        const geo = new LocalGeoLocator([{ source: "dbip", read: () => answer("Accra (Osu Klottey)", "Africa/Accra") }, { source: "ip2location", read: () => null }], null, () => ({ hosting: [], mobile: [], proxy: [] }) as never);
        expect(await geo.lookup("8.8.8.8")).toMatchObject({ city: "Accra", timezone: "Africa/Accra", geoGuesses: { dbip: [5.6, -0.2] } });
        expect(await geo.lookup("127.0.0.1")).toBeNull();
        expect(geo.sources).toEqual(["dbip", "ip2location"]);
    });
});

describe("archives des bases", () => {
    const body = Buffer.from("the database".repeat(100));
    it("trouve le fichier .mmdb d'un .tar.gz", () => {
        const entry = (name: string, data: Buffer) => {
            const head = Buffer.alloc(512);
            head.write(name, 0);
            head.write(data.length.toString(8).padStart(11, "0"), 124);
            return Buffer.concat([head, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
        };
        const tar = Buffer.concat([entry("GeoLite2/LICENSE.txt", Buffer.from("x")), entry("GeoLite2/GeoLite2-City.mmdb", body), Buffer.alloc(1024)]);
        expect(mmdbFrom(gzipSync(tar)).equals(body)).toBe(true);
        expect(() => mmdbFrom(gzipSync(entry("a.txt", body)))).toThrow("No .mmdb");
    });
    it("trouve le fichier .MMDB d'un .zip, tailles absentes de l'en-tête local", () => {
        const data = deflateRawSync(body);
        const name = Buffer.from("IP2LOCATION-LITE-DB11.MMDB");
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt16LE(name.length, 28);
        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0);
        end.writeUInt16LE(1, 10);
        end.writeUInt32LE(30 + name.length + data.length, 16);
        expect(mmdbFrom(Buffer.concat([local, name, data, central, name, end])).equals(body)).toBe(true);
        expect(() => mmdbFrom(Buffer.from("INVALID TOKEN"))).toThrow("No .mmdb");
    });
});
