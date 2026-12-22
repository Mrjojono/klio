import { describe, expect, it } from "bun:test";
import { matchesLive } from "../../src/application/clicks/liveFilter";
import type { ClickRealtimeEvent } from "../../src/domain/services";

const event = (click: object = {}): ClickRealtimeEvent => ({
    type: "click",
    workspaceId: "w",
    linkId: "l",
    code: "promo",
    position: null,
    click: { country: "Togo", city: null, isBot: false, ...click },
});
const scope = { workspaceId: "w", includeBots: false, filters: {} };

describe("clics en direct", () => {
    it("ne sort jamais du workspace ni du lien", () => {
        expect(matchesLive(event(), scope)).toBe(true);
        expect(matchesLive(event(), { ...scope, workspaceId: "other" })).toBe(false);
        expect(matchesLive(event(), { ...scope, linkId: "other" })).toBe(false);
    });
    it("suit les filtres cumulés, « unknown » pour une donnée absente", () => {
        expect(matchesLive(event(), { ...scope, filters: { country: "Togo", city: "unknown" } })).toBe(true);
        expect(matchesLive(event({ city: "Lomé" }), { ...scope, filters: { country: "Togo", city: "unknown" } })).toBe(false);
        expect(matchesLive(event(), { ...scope, filters: { country: "France" } })).toBe(false);
    });
    it("écarte les robots sauf demande", () => {
        expect(matchesLive(event({ isBot: true }), scope)).toBe(false);
        expect(matchesLive(event({ isBot: true }), { ...scope, includeBots: true })).toBe(true);
    });
});
