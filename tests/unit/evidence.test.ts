import { describe, expect, it } from "bun:test";
import { computeAuditLeaf, payloadDigest } from "../../src/shared/auditLeaf";
import { computeClickLeaf } from "../../src/shared/clickLeaf";
import { verifyEvidence, type EvidenceData } from "../../src/shared/evidence";
import { MerkleTree } from "../../src/shared/merkle";

/** Un lot avec un clic et une modification du lien, plus un clic en attente. */
function report(): EvidenceData {
    const click = { clickId: "c1", linkCode: "promo", clickedAtMs: 1_000, ipHash: null, countryCode: "TG", destinationUrl: "https://a.example/", isBot: false };
    const payload = { code: "promo", changes: { targetUrl: { from: "a", to: "b" } } };
    const event = { entryId: "e1", kind: "link.updated", subjectId: "l1", occurredAtMs: 2_000, payload, payloadDigest: payloadDigest(payload) };
    const tree = new MerkleTree([
        computeClickLeaf({ ...click, clickedAt: new Date(click.clickedAtMs) }),
        computeAuditLeaf({ ...event, occurredAt: new Date(event.occurredAtMs) }),
    ]);
    const at = (i: number) => ({ anchorId: "a", leaf: tree.leaf(i), leafIndex: i, proof: tree.proof(i) });
    return {
        anchors: [{ id: "a", merkleRoot: tree.root }],
        clicks: [{ ...click, inclusion: at(0) }, { ...click, clickId: "c2", inclusion: null }],
        history: [{ ...event, inclusion: at(1) }],
    };
}

describe("rapport de preuves", () => {
    it("distingue intact et en attente", () => {
        expect(verifyEvidence(report())).toMatchObject({ intact: 2, altered: 0, pending: 1 });
    });
    it("détecte un clic, un historique ou une racine modifiés", () => {
        const click = report();
        click.clicks[0]!.countryCode = "FR";
        expect(verifyEvidence(click).clicks[0]!.verdict).toBe("altered");
        const history = report();
        history.history[0]!.payload = { code: "promo", changes: {} };
        expect(verifyEvidence(history).history[0]!.verdict).toBe("altered");
        const root = report();
        root.anchors[0]!.merkleRoot = `0x${"1".repeat(64)}`;
        expect(verifyEvidence(root)).toMatchObject({ intact: 0, altered: 2 });
    });
    it("ne plante pas sur un fichier abîmé", () => {
        const broken = report();
        broken.clicks[0]!.ipHash = "not-hex";
        broken.anchors = [];
        expect(verifyEvidence(broken).altered).toBe(2);
    });
});
