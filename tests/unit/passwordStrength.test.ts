import { describe, expect, it } from "bun:test";
import { isGuessable } from "../../src/domain/passwordStrength";
import { rules } from "../helpers/rules";

const weak = (p: string, personal: string[] = []) => isGuessable(p, rules.passwordWords, personal);

describe("mots de passe faciles à deviner", () => {
    it("refuse un mot courant habillé, répété ou doublé", () => {
        for (const p of ["password123456", "P@ssw0rd2026!", "123password", "Mot-de-passe-1", "motdepasse!!", "passwordpassword", "AdminKlio2026", "Azertyuiop1", "Décembre2026", "$ecret12345"]) {
            expect([p, weak(p)]).toEqual([p, true]);
        }
    });
    it("refuse les suites et les répétitions", () => {
        for (const p of ["1234567890", "9081726354", "aaaaaaaaaaaa", "abcabcabcabc", "abcdefghij", "abcdefgh2026"]) expect([p, weak(p)]).toEqual([p, true]);
    });
    it("refuse le nom et l'adresse du compte", () => {
        const me = ["afi.mensah@acme.example", "Afi Mensah"];
        for (const p of ["mensah2026!", "AfiMensah123", "acme123456"]) expect([p, weak(p, me)]).toEqual([p, true]);
        expect(weak("mensah2026!")).toBe(false);
    });
    it("accepte une phrase ou un mot de passe aléatoire", () => {
        for (const p of ["correct horse battery", "trois-tasses-de-the", "nouveau-mot-de-passe", "k7#Vq2!xRz", "8f14e45f-ceea-467f", "!)(#*&%^_+"]) expect([p, weak(p, ["Joan", "joan@example.com"])]).toEqual([p, false]);
    });
});
