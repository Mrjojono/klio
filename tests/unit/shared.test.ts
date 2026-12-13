import { describe, expect, it } from "bun:test";
import { keccak256, toHex, type Hex } from "viem";
import { computeClickLeaf } from "../../src/shared/clickLeaf";
import { CODE_ALPHABET, isReservedCode, randomCode } from "../../src/shared/code";
import { MerkleTree, verifyProof } from "../../src/shared/merkle";
import { withParams, withUtm } from "../../src/shared/url";

const leaves = (n: number): Hex[] => Array.from({ length: n }, (_, i) => keccak256(toHex(`leaf-${i}`)));

describe("MerkleTree", () => {
    it("produit des preuves valides pour chaque feuille, quelle que soit la taille", () => {
        for (let n = 1; n <= 17; n++) {
            const tree = new MerkleTree(leaves(n));
            for (let i = 0; i < n; i++) {
                expect(verifyProof(tree.root, tree.leaf(i), tree.proof(i))).toBe(true);
            }
        }
    });

    it("une feuille unique est sa propre racine", () => {
        const [leaf] = leaves(1);
        const tree = new MerkleTree([leaf!]);
        expect(tree.root).toBe(leaf!);
        expect(tree.proof(0)).toEqual([]);
    });

    it("rejette une feuille falsifiée ou une preuve d'une autre feuille", () => {
        const tree = new MerkleTree(leaves(5));
        expect(verifyProof(tree.root, keccak256(toHex("forged")), tree.proof(0))).toBe(false);
        expect(verifyProof(tree.root, tree.leaf(0), tree.proof(1))).toBe(false);
    });

    it("refuse un arbre vide", () => {
        expect(() => new MerkleTree([])).toThrow();
    });
});

describe("computeClickLeaf", () => {
    const base = {
        clickId: "c1",
        linkCode: "abc",
        clickedAt: new Date("2026-01-01T00:00:00Z"),
        ipHash: "a".repeat(64),
        countryCode: "FR",
        destinationUrl: "https://example.com",
        isBot: false,
    };

    it("est déterministe", () => {
        expect(computeClickLeaf(base)).toBe(computeClickLeaf({ ...base }));
    });

    it("change si une donnée du clic change", () => {
        const leaf = computeClickLeaf(base);
        expect(computeClickLeaf({ ...base, countryCode: "DE" })).not.toBe(leaf);
        expect(computeClickLeaf({ ...base, clickedAt: new Date(base.clickedAt.getTime() + 1) })).not.toBe(leaf);
        expect(computeClickLeaf({ ...base, isBot: true })).not.toBe(leaf);
        expect(computeClickLeaf({ ...base, ipHash: null })).not.toBe(leaf);
    });
});

describe("codes", () => {
    it("génère des codes de la bonne longueur dans l'alphabet", () => {
        for (let i = 0; i < 200; i++) {
            const code = randomCode(8);
            expect(code).toHaveLength(8);
            expect([...code].every((ch) => CODE_ALPHABET.includes(ch))).toBe(true);
        }
    });

    it("protège les chemins de l'application", () => {
        expect(isReservedCode("API")).toBe(true);
        expect(isReservedCode("dashboard")).toBe(true);
        expect(isReservedCode("promo")).toBe(false);
    });
});

describe("url", () => {
    it("ajoute les UTM", () => {
        expect(withUtm("https://a.com/x?y=1", { source: "news", campaign: "noel" })).toBe(
            "https://a.com/x?y=1&utm_source=news&utm_campaign=noel",
        );
    });

    it("ne remplace pas les paramètres existants quand override=false", () => {
        expect(withParams("https://a.com/?ref=keep", { ref: "new", x: "1" }, false)).toBe("https://a.com/?ref=keep&x=1");
    });
});
