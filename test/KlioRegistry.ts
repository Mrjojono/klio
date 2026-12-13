import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";
import { getAddress, keccak256, toHex } from "viem";

import { MerkleTree } from "../src/shared/merkle.ts";

// Vérifie que l'arbre Merkle côté serveur (TypeScript) et le contrat donnent le même résultat.
describe("KlioRegistry × MerkleTree", async function () {
    const { viem } = await network.connect();

    it("accepte toutes les preuves générées par le serveur, rejette une feuille falsifiée", async function () {
        const [wallet] = await viem.getWalletClients();
        const registry = await viem.deployContract("KlioRegistry", [wallet!.account.address, wallet!.account.address]);
        const leaves = Array.from({ length: 7 }, (_, i) => keccak256(toHex(`click-${i}`)));
        const tree = new MerkleTree(leaves);

        await registry.write.anchorRoot([tree.root, 7n]);

        for (const [i, leaf] of leaves.entries()) {
            assert.equal(await registry.read.verifyLeaf([tree.root, leaf, tree.proof(i)]), true, `leaf ${i}`);
        }
        const forged = keccak256(toHex("forged"));
        assert.equal(await registry.read.verifyLeaf([tree.root, forged, tree.proof(0)]), false);
    });

    it("émet RootAnchored avec l'adresse de l'anchorer", async function () {
        const [wallet] = await viem.getWalletClients();
        const me = wallet!.account.address;
        const registry = await viem.deployContract("KlioRegistry", [me, me]);
        const root = keccak256(toHex("root"));
        await viem.assertions.emit(registry.write.anchorRoot([root, 1n]), registry, "RootAnchored");
        assert.equal(await registry.read.anchoredBy([root]), getAddress(me));
    });
});
