/**
 * Rapport de preuves (ADR-016) : format et vérification. Fonctions pures, utilisées par le
 * serveur et par `scripts/verify-evidence.ts`, qui revérifie un fichier sans Klio.
 */
import type { Hex } from "viem";
import { AUDIT_DIGEST_ENCODING, AUDIT_LEAF_ENCODING, computeAuditLeaf, payloadDigest } from "./auditLeaf";
import { computeClickLeaf, LEAF_ENCODING } from "./clickLeaf";
import { verifyProof } from "./merkle";

export const EVIDENCE_FORMAT = "klio-evidence/v1";
export const EVIDENCE_ENCODINGS = {
    click: LEAF_ENCODING,
    audit: AUDIT_LEAF_ENCODING,
    auditDigest: AUDIT_DIGEST_ENCODING,
    merkle: "sorted-pair keccak256 (OpenZeppelin MerkleProof compatible)",
};

/** Place d'un enregistrement dans un lot ; null tant qu'il attend le prochain. */
export type Inclusion = { anchorId: string; leaf: string; leafIndex: number; proof: string[] } | null;

export type EvidenceClick = {
    clickId: string;
    linkCode: string;
    clickedAtMs: number;
    ipHash: string | null;
    countryCode: string | null;
    destinationUrl: string | null;
    isBot: boolean;
    inclusion: Inclusion;
};

export type EvidenceEvent = {
    entryId: string;
    kind: string;
    subjectId: string;
    occurredAtMs: number;
    payload: Record<string, unknown>;
    payloadDigest: string;
    inclusion: Inclusion;
};

export type EvidenceData = {
    anchors: { id: string; merkleRoot: string }[];
    clicks: EvidenceClick[];
    history: EvidenceEvent[];
};

/** intact : conforme à son lot ; altered : les données ne donnent plus l'empreinte ou la racine. */
export type Verdict = "intact" | "altered" | "pending";

function verdict(data: () => Hex, inclusion: Inclusion, roots: Map<string, string>): Verdict {
    if (!inclusion) return "pending";
    const root = roots.get(inclusion.anchorId);
    try {
        const ok =
            root !== undefined &&
            data().toLowerCase() === inclusion.leaf.toLowerCase() &&
            verifyProof(root as Hex, inclusion.leaf as Hex, inclusion.proof as Hex[]);
        return ok ? "intact" : "altered";
    } catch {
        return "altered";
    }
}

export function verifyEvidence(report: EvidenceData) {
    const roots = new Map(report.anchors.map((a) => [a.id, a.merkleRoot]));
    const clicks = report.clicks.map((c) => ({
        id: c.clickId,
        verdict: verdict(
            () => computeClickLeaf({ ...c, clickedAt: new Date(c.clickedAtMs) }),
            c.inclusion,
            roots,
        ),
    }));
    const history = report.history.map((e) => ({
        id: e.entryId,
        verdict: verdict(
            () => {
                if (payloadDigest(e.payload) !== e.payloadDigest) throw new Error("payload changed");
                return computeAuditLeaf({ ...e, occurredAt: new Date(e.occurredAtMs) });
            },
            e.inclusion,
            roots,
        ),
    }));
    const all = [...clicks, ...history];
    const count = (v: Verdict) => all.filter((r) => r.verdict === v).length;
    return { clicks, history, intact: count("intact"), altered: count("altered"), pending: count("pending") };
}
