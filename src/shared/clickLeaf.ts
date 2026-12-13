import { encodeAbiParameters, keccak256, parseAbiParameters, zeroHash, type Hex } from "viem";

export const LEAF_ENCODING =
    "keccak256(keccak256(abi.encode(string clickId, string linkCode, uint64 clickedAtMs, bytes32 ipHash, string countryCode, string destinationUrl, bool isBot)))";

export type LeafInput = {
    clickId: string;
    linkCode: string;
    clickedAt: Date;
    /** HMAC-SHA256 hex (64 caractères, sans 0x) ou null. */
    ipHash: string | null;
    countryCode: string | null;
    destinationUrl: string | null;
    isBot: boolean;
};

const PARAMS = parseAbiParameters("string, string, uint64, bytes32, string, string, bool");

/**
 * Empreinte d'un clic. Le double hachage évite qu'une feuille soit confondue
 * avec un nœud interne de l'arbre (attaque par seconde préimage).
 */
export function computeClickLeaf(input: LeafInput): Hex {
    const encoded = encodeAbiParameters(PARAMS, [
        input.clickId,
        input.linkCode,
        BigInt(input.clickedAt.getTime()),
        input.ipHash ? (`0x${input.ipHash}` as Hex) : zeroHash,
        input.countryCode ?? "",
        input.destinationUrl ?? "",
        input.isBot,
    ]);
    return keccak256(keccak256(encoded));
}
