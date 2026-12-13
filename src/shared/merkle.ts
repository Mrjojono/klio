import { concatHex, keccak256, type Hex } from "viem";

/**
 * Arbre de Merkle à hachage commutatif (paires triées), compatible avec
 * OpenZeppelin MerkleProof et `KlioRegistry.verifyLeaf`.
 * Un nœud sans frère remonte tel quel au niveau supérieur.
 */

export function hashPair(a: Hex, b: Hex): Hex {
    return BigInt(a) < BigInt(b) ? keccak256(concatHex([a, b])) : keccak256(concatHex([b, a]));
}

export class MerkleTree {
    private readonly layers: Hex[][];

    constructor(leaves: Hex[]) {
        if (leaves.length === 0) throw new Error("MerkleTree needs at least one leaf");
        const layers: Hex[][] = [leaves.map((l) => l.toLowerCase() as Hex)];
        while (layers.at(-1)!.length > 1) {
            const prev = layers.at(-1)!;
            const next: Hex[] = [];
            for (let i = 0; i < prev.length; i += 2) {
                const left = prev[i]!;
                const right = prev[i + 1];
                next.push(right === undefined ? left : hashPair(left, right));
            }
            layers.push(next);
        }
        this.layers = layers;
    }

    get root(): Hex {
        return this.layers.at(-1)![0]!;
    }

    leaf(index: number): Hex {
        const leaf = this.layers[0]![index];
        if (leaf === undefined) throw new RangeError(`Leaf index ${index} out of range`);
        return leaf;
    }

    get size(): number {
        return this.layers[0]!.length;
    }

    proof(index: number): Hex[] {
        if (index < 0 || index >= this.size) throw new RangeError(`Leaf index ${index} out of range`);
        const proof: Hex[] = [];
        let i = index;
        for (const layer of this.layers.slice(0, -1)) {
            const sibling = layer[i % 2 === 0 ? i + 1 : i - 1];
            if (sibling !== undefined) proof.push(sibling);
            i = Math.floor(i / 2);
        }
        return proof;
    }
}

export function verifyProof(root: Hex, leaf: Hex, proof: Hex[]): boolean {
    const computed = proof.reduce<Hex>((acc, sibling) => hashPair(acc, sibling), leaf.toLowerCase() as Hex);
    return computed === root.toLowerCase();
}
