import type { Hex } from "viem";
import type { Principal } from "../../domain/entities/Account";
import { AnchorStatus, type Anchor } from "../../domain/entities/Anchor";
import type { AuditEntry } from "../../domain/entities/Audit";
import type { IAnchorRepository, IAuditRepository, IClickRepository, ILinkRepository } from "../../domain/repositories";
import type { IAnchorRegistry } from "../../domain/services";
import {
    EVIDENCE_ENCODINGS,
    EVIDENCE_FORMAT,
    verifyEvidence,
    type EvidenceClick,
    type EvidenceEvent,
    type Inclusion,
} from "../../shared/evidence";
import { MerkleTree } from "../../shared/merkle";
import { resolveLink } from "../links/resolveLink";
import { anchorView } from "./Proofs";

/** Au-delà, le rapport le dit et invite à réduire la période. */
export const EVIDENCE_MAX_CLICKS = 2_000;
const MAX_HISTORY = 500;
const CHAIN_CHECKS_AT_ONCE = 10;

export class BuildEvidenceReportUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly clicks: IClickRepository,
        private readonly audit: IAuditRepository,
        private readonly anchors: IAnchorRepository,
        private readonly registry: IAnchorRegistry | null,
        private readonly maxClicks = EVIDENCE_MAX_CLICKS,
    ) {}

    async execute(principal: Principal, ref: string, period: { from?: Date; to?: Date }, now = new Date()) {
        const link = await resolveLink(this.links, ref, principal);
        const from = period.from ?? link.createdAt;
        const to = period.to ?? now;
        const [rows, entries] = await Promise.all([
            this.clicks.findByLinkBetween(link.id, { from, to }, this.maxClicks + 1),
            this.historyOf(principal.workspaceId, link.id),
        ]);
        const included = rows.slice(0, this.maxClicks);

        const ids = [...new Set([...included, ...entries].flatMap((r) => (r.anchorId ? [r.anchorId] : [])))];
        const anchors = await this.anchors.findByIds(ids);
        const trees = new Map<string, MerkleTree>();
        for (const a of anchors) trees.set(a.id, new MerkleTree((await this.anchors.findLeaves(a.id)) as Hex[]));

        const inclusion = (r: { anchorId: string | null; leafIndex: number | null }): Inclusion => {
            const tree = r.anchorId ? trees.get(r.anchorId) : undefined;
            if (!tree || r.leafIndex == null) return null;
            return { anchorId: r.anchorId!, leaf: tree.leaf(r.leafIndex), leafIndex: r.leafIndex, proof: tree.proof(r.leafIndex) };
        };
        const clicks: EvidenceClick[] = included.map((c) => ({
            clickId: c.id,
            linkCode: link.code,
            clickedAtMs: c.clickedAt.getTime(),
            ipHash: c.ipHash,
            countryCode: c.countryCode,
            destinationUrl: c.destinationUrl,
            isBot: c.isBot,
            inclusion: inclusion(c),
        }));
        const history: EvidenceEvent[] = entries.map((e) => ({
            entryId: e.id,
            kind: e.kind,
            subjectId: e.subjectId,
            occurredAtMs: e.occurredAt.getTime(),
            payload: e.payload,
            payloadDigest: e.payloadDigest,
            inclusion: inclusion(e),
        }));

        const onChain = await this.checkOnChain(anchors);
        const batches = anchors.map((a) => ({
            ...anchorView(a, this.registry),
            /** false : la liste d'empreintes conservée ne donne plus la racine du lot. */
            batchIntact: trees.get(a.id)!.root === a.merkleRoot,
            /** true/false : racine trouvée ou non sur la chaîne ; null : pas vérifiable. */
            onChain: onChain.get(a.id) ?? null,
        }));
        const data = { anchors: batches, clicks, history };
        const result = verifyEvidence(data);

        return {
            format: EVIDENCE_FORMAT,
            generatedAt: now,
            encodings: EVIDENCE_ENCODINGS,
            link: {
                code: link.code,
                title: link.title,
                targetUrl: link.targetUrl,
                status: link.status,
                createdAt: link.createdAt,
            },
            period: { from, to },
            registry: this.registry
                ? { chainId: this.registry.chainId, contractAddress: this.registry.contractAddress }
                : null,
            summary: {
                clicks: clicks.length,
                /** D'autres clics existent sur la période : la réduire pour les obtenir. */
                truncated: rows.length > this.maxClicks,
                history: history.length,
                intact: result.intact,
                altered: result.altered,
                pending: result.pending,
                batches: batches.length,
                batchesOnChain: batches.filter((b) => b.onChain === true).length,
            },
            anchors: batches,
            /** Le verdict aide à lire ; le vérificateur le recalcule sans s'y fier. */
            clicks: clicks.map((c, i) => ({ ...c, verdict: result.clicks[i]!.verdict })),
            history: history.map((e, i) => ({ ...e, verdict: result.history[i]!.verdict })),
        };
    }

    /** Toute la vie du lien, la plus ancienne d'abord. */
    private async historyOf(workspaceId: string, linkId: string): Promise<AuditEntry[]> {
        const entries: AuditEntry[] = [];
        let cursor: string | undefined;
        do {
            const page = await this.audit.list({ workspaceId, subjectId: linkId, limit: 100, cursor });
            entries.push(...page.items);
            cursor = page.nextCursor ?? undefined;
        } while (cursor && entries.length < MAX_HISTORY);
        return entries.slice(0, MAX_HISTORY).reverse();
    }

    private async checkOnChain(anchors: Anchor[]) {
        const found = new Map<string, boolean>();
        const registry = this.registry;
        if (!registry) return found;
        const confirmed = anchors.filter((a) => a.status === AnchorStatus.CONFIRMED && a.chainId === registry.chainId);
        for (let i = 0; i < confirmed.length; i += CHAIN_CHECKS_AT_ONCE) {
            await Promise.all(
                confirmed.slice(i, i + CHAIN_CHECKS_AT_ONCE).map(async (a) => {
                    // Chaîne injoignable : « pas vérifié » plutôt qu'un faux verdict.
                    const at = await registry.anchoredAt(a.merkleRoot).catch(() => undefined);
                    if (at !== undefined) found.set(a.id, at !== null);
                }),
            );
        }
        return found;
    }
}
