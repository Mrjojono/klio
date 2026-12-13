import type { Hex } from "viem";
import { AnchorStatus, type Anchor } from "../../domain/entities/Anchor";
import type { IAnchorRepository, IAuditRepository, IClickRepository } from "../../domain/repositories";
import type { IAnchorRegistry, Logger } from "../../domain/services";
import { computeAuditLeaf } from "../../shared/auditLeaf";
import { computeClickLeaf } from "../../shared/clickLeaf";
import { MerkleTree } from "../../shared/merkle";

export type AnchoringOptions = {
    batchSize: number;
    /** Délai après enrichissement avant d'ancrer un clic (laisse les données se stabiliser). */
    settleMs?: number;
};

export type AnchoringResult = {
    created: Anchor | null;
    confirmed: string[];
    errors: { anchorId: string; error: string }[];
};

/**
 * Regroupe les clics pas encore ancrés dans un arbre de Merkle, enregistre la racine,
 * puis la publie sur la chaîne si un registre est configuré. Les ancres non confirmées
 * (échec RPC, crash) sont reprises à l'exécution suivante.
 */
export class RunAnchoringUseCase {
    constructor(
        private readonly clicks: IClickRepository,
        private readonly anchors: IAnchorRepository,
        private readonly registry: IAnchorRegistry | null,
        private readonly logger: Logger,
        private readonly options: AnchoringOptions,
        private readonly audit: IAuditRepository | null = null,
    ) {}

    async execute(now = new Date()): Promise<AnchoringResult> {
        const created = await this.commitBatch(now);
        const result: AnchoringResult = { created, confirmed: [], errors: [] };
        if (!this.registry) return result;

        for (const anchor of await this.anchors.findUnconfirmed(20)) {
            try {
                await this.publish(this.registry, anchor);
                result.confirmed.push(anchor.id);
            } catch (err) {
                const error = err instanceof Error ? err.message : String(err);
                await this.anchors.markError(anchor.id, error.slice(0, 2_000));
                result.errors.push({ anchorId: anchor.id, error });
                this.logger.warn({ err, anchorId: anchor.id }, "anchor publication failed");
            }
        }
        return result;
    }

    private async commitBatch(now: Date): Promise<Anchor | null> {
        const settledBefore = new Date(now.getTime() - (this.options.settleMs ?? 60_000));
        // Le journal de sécurité passe en premier : il ne doit jamais attendre derrière les clics.
        const audits = this.audit ? await this.audit.findAnchorable(settledBefore, this.options.batchSize) : [];
        const batch = await this.clicks.findAnchorable(settledBefore, this.options.batchSize - audits.length);
        if (batch.length === 0 && audits.length === 0) return null;

        const auditLeaves = audits.map((e) =>
            computeAuditLeaf({
                entryId: e.id,
                kind: e.kind,
                subjectId: e.subjectId,
                occurredAt: e.occurredAt,
                payloadDigest: e.payloadDigest,
            }),
        );
        const clickLeaves = batch.map((c) =>
            computeClickLeaf({
                clickId: c.id,
                linkCode: c.linkCode,
                clickedAt: c.clickedAt,
                ipHash: c.ipHash,
                countryCode: c.countryCode,
                destinationUrl: c.destinationUrl,
                isBot: c.isBot,
            }),
        );
        const leaves = [...auditLeaves, ...clickLeaves];
        const tree = new MerkleTree(leaves);
        const times = [...audits.map((e) => e.occurredAt), ...batch.map((c) => c.clickedAt)].map((d) => d.getTime());

        const anchor = await this.anchors.createBatch(
            {
                merkleRoot: tree.root,
                leaves,
                fromClickedAt: new Date(Math.min(...times)),
                toClickedAt: new Date(Math.max(...times)),
            },
            batch.map((c, i) => ({ clickId: c.id, leafIndex: audits.length + i, leafHash: clickLeaves[i]! })),
            audits.map((e, i) => ({ entryId: e.id, leafIndex: i, leafHash: auditLeaves[i]! })),
        );
        this.logger.info(
            { anchorId: anchor.id, leaves: leaves.length, audits: audits.length, root: tree.root },
            "anchor batch committed",
        );
        return anchor;
    }

    private async publish(registry: IAnchorRegistry, anchor: Anchor): Promise<void> {
        let txHash = anchor.txHash as Hex | null;

        if (anchor.status === AnchorStatus.COMMITTED || !txHash) {
            // Racine déjà publiée (crash entre l'envoi et l'enregistrement) : on ne la renvoie pas.
            const existing = await registry.anchoredAt(anchor.merkleRoot);
            if (existing) {
                await this.anchors.markConfirmed(anchor.id, { blockNumber: null, anchoredAt: existing });
                return;
            }
            ({ txHash } = await registry.anchorRoot(anchor.merkleRoot, anchor.leafCount));
            await this.anchors.markSubmitted(anchor.id, {
                chainId: registry.chainId,
                contractAddress: registry.contractAddress,
                txHash,
            });
        }

        const receipt = await registry.waitForReceipt(txHash);
        await this.anchors.markConfirmed(anchor.id, receipt);
    }
}
