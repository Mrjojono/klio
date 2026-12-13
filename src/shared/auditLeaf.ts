import { encodeAbiParameters, keccak256, parseAbiParameters, toBytes, type Hex } from "viem";

export const AUDIT_LEAF_ENCODING =
    'keccak256(keccak256(abi.encode(string "klio.audit.v1", string entryId, string kind, string subjectId, uint64 occurredAtMs, bytes32 payloadDigest)))';
export const AUDIT_DIGEST_ENCODING = "keccak256(utf8(canonical JSON: sorted keys, no whitespace))";

const TAG = "klio.audit.v1";
const PARAMS = parseAbiParameters("string, string, string, string, uint64, bytes32");

/** JSON déterministe : clés triées à tous les niveaux (Postgres JSONB ne garde pas l'ordre). */
export function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function payloadDigest(payload: unknown): Hex {
    return keccak256(toBytes(canonicalJson(payload)));
}

export type AuditLeafInput = {
    entryId: string;
    kind: string;
    subjectId: string;
    occurredAt: Date;
    payloadDigest: string;
};

/**
 * Empreinte d'une entrée d'audit. L'étiquette « klio.audit.v1 » sépare ces feuilles de
 * celles des clics (encodage différent), le double hachage protège de la seconde préimage.
 */
export function computeAuditLeaf(input: AuditLeafInput): Hex {
    const encoded = encodeAbiParameters(PARAMS, [
        TAG,
        input.entryId,
        input.kind,
        input.subjectId,
        BigInt(input.occurredAt.getTime()),
        input.payloadDigest as Hex,
    ]);
    return keccak256(keccak256(encoded));
}
