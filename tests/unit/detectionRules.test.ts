import { describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HEURISTIC_CODES } from "../../src/domain/security/rules";
import { analyzeHost } from "../../src/domain/security/lookalike";
import { loadDetectionRules, parseDetectionRules } from "../../src/infrastructure/config/detectionRules";

const shipped = () => JSON.parse(readFileSync("config/detection.json", "utf8"));

describe("règles de détection (ADR-009)", () => {
    it("le fichier livré est valide et donne un poids à chaque indice", () => {
        const rules = loadDetectionRules();
        for (const code of HEURISTIC_CODES) expect(typeof rules.scores[code]).toBe("number");
        expect(rules.brands.paypal).toContain("paypal.com");
        expect(rules.shorteners).toContain("bit.ly");
        // Les clés $comment documentent le fichier : elles ne deviennent pas des marques.
        expect(Object.keys(rules.brands).some((k) => k.startsWith("$"))).toBe(false);
    });

    it("un poids manquant ou une marque mal formée arrête le démarrage avec le champ fautif", () => {
        const missing = shipped();
        delete missing.scores.homograph;
        expect(() => parseDetectionRules(missing)).toThrow(/scores\.homograph/);
        const badBrand = shipped();
        badBrand.brands["Pay-Pal"] = ["paypal.com"];
        expect(() => parseDetectionRules(badBrand)).toThrow(/brands/);
    });

    it("un fichier remplacé change la détection sans toucher au code", () => {
        const custom = shipped();
        custom.brands = { acmebank: ["acmebank.com"] };
        const path = join(tmpdir(), `klio-rules-${Date.now()}.json`);
        writeFileSync(path, JSON.stringify(custom));
        const rules = loadDetectionRules(path);
        expect(analyzeHost("acmebank-login.example", [], rules).map((s) => s.code)).toContain("brand_impersonation");
        expect(analyzeHost("paypal-login.example", [], rules).map((s) => s.code)).not.toContain("brand_impersonation");
    });

    it("un fichier absent donne une erreur claire", () => {
        expect(() => loadDetectionRules("/nonexistent/rules.json")).toThrow(/Cannot read detection rules/);
    });
});
