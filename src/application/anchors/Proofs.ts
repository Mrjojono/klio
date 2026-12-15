import type { Scope } from "../../domain/entities/Account";
import type { Hex } from "viem";
import { AnchorStatus, type Anchor } from "../../domain/entities/Anchor";
import { BusinessRuleError, NotFoundError } from "../../domain/errors";
import type {
    ClickWithLinkCode,
    IAnchorRepository,
    IAuditRepository,
    IClickRepository,
    ILinkRepository,
    PageQuery,
    WorkspaceFilter,
} from "../../domain/repositories";
import type { IAnchorRegistry } from "../../domain/services";
import { AUDIT_DIGEST_ENCODING, AUDIT_LEAF_ENCODING, computeAuditLeaf, payloadDigest } from "../../shared/auditLeaf";
import { computeClickLeaf, LEAF_ENCODING } from "../../shared/clickLeaf";
import { MerkleTree, verifyProof } from "../../shared/merkle";

export function anchorView(anchor: Anchor, registry: IAnchorRegistry | null) {
    return {
        id: anchor.id,
        merkleRoot: anchor.merkleRoot,
        leafCount: anchor.leafCount,
        fromClickedAt: anchor.fromClickedAt,
        toClickedAt: anchor.toClickedAt,
        status: anchor.status,
        chainId: anchor.chainId,
        contractAddress: anchor.contractAddress,
        txHash: anchor.txHash,
        blockNumber: anchor.blockNumber?.toString() ?? null,
        anchoredAt: anchor.anchoredAt,
        explorerUrl:
            anchor.txHash && registry?.explorerTxUrl && anchor.chainId === registry.chainId
                ? registry.explorerTxUrl(anchor.txHash)
                : null,
        error: anchor.error,
        auditCount: anchor.auditCount,
        createdAt: anchor.createdAt,
    };
}

/** Garde en mémoire les arbres déjà reconstruits pendant une requête. */
class TreeCache {
    private readonly trees = new Map<string, MerkleTree>();
    constructor(private readonly anchors: IAnchorRepository) {}

    async get(anchorId: string): Promise<MerkleTree> {
        let tree = this.trees.get(anchorId);
        if (!tree) {
            tree = new MerkleTree((await this.anchors.findLeaves(anchorId)) as Hex[]);
            this.trees.set(anchorId, tree);
        }
        return tree;
    }
}

function leafOf(click: ClickWithLinkCode): Hex {
    return computeClickLeaf({
        clickId: click.id,
        linkCode: click.linkCode,
        clickedAt: click.clickedAt,
        ipHash: click.ipHash,
        countryCode: click.countryCode,
        destinationUrl: click.destinationUrl,
        isBot: click.isBot,
    });
}

export class GetClickProofUseCase {
    constructor(
        private readonly clicks: IClickRepository,
        private readonly links: ILinkRepository,
        private readonly anchors: IAnchorRepository,
        private readonly registry: IAnchorRegistry | null,
    ) {}

    async execute(clickId: string, scope?: Scope) {
        const click = await this.clicks.findById(clickId);
        if (!click) throw new NotFoundError("Click");
        if (scope) {
            const owner = await this.links.findById(click.linkId);
            if (owner?.workspaceId !== scope.workspaceId) throw new NotFoundError("Click");
        }
        if (!click.anchorId || click.leafIndex == null) {
            throw new BusinessRuleError("NOT_ANCHORED_YET", "This click will be included in the next anchor batch");
        }
        const [link, anchor] = await Promise.all([
            this.links.findById(click.linkId),
            this.anchors.findById(click.anchorId),
        ]);
        if (!link || !anchor) throw new NotFoundError("Anchor");

        const tree = await new TreeCache(this.anchors).get(anchor.id);
        const storedLeaf = tree.leaf(click.leafIndex);
        const recomputed = leafOf({ ...click, linkCode: link.code });
        const proof = tree.proof(click.leafIndex);

        let onChain: { anchoredAt: Date | null; verified: boolean } | null = null;
        if (this.registry && anchor.status === AnchorStatus.CONFIRMED) {
            const [anchoredAt, verified] = await Promise.all([
                this.registry.anchoredAt(anchor.merkleRoot),
                this.registry.verifyLeaf(anchor.merkleRoot, storedLeaf, proof),
            ]);
            onChain = { anchoredAt, verified };
        }

        return {
            leafEncoding: LEAF_ENCODING,
            leafData: {
                clickId: click.id,
                linkCode: link.code,
                clickedAtMs: click.clickedAt.getTime(),
                ipHash: click.ipHash,
                countryCode: click.countryCode,
                destinationUrl: click.destinationUrl,
                isBot: click.isBot,
            },
            leaf: storedLeaf,
            leafIndex: click.leafIndex,
            proof,
            root: anchor.merkleRoot,
            /** false si les données du clic en base ont été modifiées après l'ancrage. */
            dataIntact: recomputed === storedLeaf,
            validProof: verifyProof(anchor.merkleRoot, storedLeaf, proof),
            onChain,
            anchor: anchorView(anchor, this.registry),
        };
    }
}

/** Rapport public d'un lien (si publicStats) : chaque clic avec sa preuve d'inclusion. */
export class BuildVerificationReportUseCase {
    constructor(
        private readonly clicks: IClickRepository,
        private readonly links: ILinkRepository,
        private readonly anchors: IAnchorRepository,
        private readonly registry: IAnchorRegistry | null,
    ) {}

    async execute(code: string, page: PageQuery) {
        const link = await this.links.findByCode(code);
        if (!link || !link.publicStats) throw new NotFoundError("Link");

        const [counts, clicks] = await Promise.all([
            this.clicks.countByLink(link.id),
            this.clicks.findAnchoredByLink(link.id, page),
        ]);

        const anchorIds = [...new Set(clicks.items.map((c) => c.anchorId!))];
        const anchors = await this.anchors.findByIds(anchorIds);
        const trees = new TreeCache(this.anchors);

        const items = [];
        for (const c of clicks.items) {
            const tree = await trees.get(c.anchorId!);
            items.push({
                clickId: c.id,
                clickedAt: c.clickedAt.toISOString(),
                clickedAtMs: c.clickedAt.getTime(),
                ipHash: c.ipHash,
                countryCode: c.countryCode,
                destinationUrl: c.destinationUrl,
                isBot: c.isBot,
                leaf: c.leafHash,
                anchorId: c.anchorId,
                leafIndex: c.leafIndex,
                proof: tree.proof(c.leafIndex!),
            });
        }

        return {
            format: "klio-click-proof/v1",
            leafEncoding: LEAF_ENCODING,
            merkle: "sorted-pair keccak256 (OpenZeppelin MerkleProof compatible)",
            link: { code: link.code, createdAt: link.createdAt, status: link.status },
            totals: {
                clicks: counts.total,
                humanClicks: link.clickCount,
                anchoredClicks: counts.anchored,
            },
            registry: this.registry
                ? { chainId: this.registry.chainId, contractAddress: this.registry.contractAddress }
                : null,
            anchors: anchors.map((a) => anchorView(a, this.registry)),
            clicks: items,
            nextCursor: clicks.nextCursor,
        };
    }
}

export class VerifyProofUseCase {
    constructor(private readonly registry: IAnchorRegistry | null) {}

    async execute(input: { root: Hex; leaf: Hex; proof: Hex[] }) {
        const validProof = verifyProof(input.root, input.leaf, input.proof);
        if (!this.registry) return { validProof, onChain: null };
        const [anchoredAt, verified] = await Promise.all([
            this.registry.anchoredAt(input.root),
            this.registry.verifyLeaf(input.root, input.leaf, input.proof),
        ]);
        return {
            validProof,
            onChain: {
                chainId: this.registry.chainId,
                contractAddress: this.registry.contractAddress,
                anchoredAt,
                verified,
            },
        };
    }
}

/**
 * Preuve qu'une décision de sécurité a été journalisée à cette date et n'a pas été modifiée :
 * contenu → digest → feuille → racine → chaîne.
 */
export class GetAuditProofUseCase {
    constructor(
        private readonly audit: IAuditRepository,
        private readonly anchors: IAnchorRepository,
        private readonly registry: IAnchorRegistry | null,
    ) {}

    async execute(entryId: string, scope?: WorkspaceFilter) {
        const entry = await this.audit.findById(entryId);
        const visible =
            entry &&
            (!scope ||
                entry.workspaceId === scope.workspaceId ||
                (entry.workspaceId === null && scope.includePlatform));
        if (!entry || !visible) throw new NotFoundError("AuditEntry");
        if (!entry.anchorId || entry.leafIndex == null) {
            throw new BusinessRuleError("NOT_ANCHORED_YET", "This entry will be included in the next anchor batch");
        }
        const anchor = await this.anchors.findById(entry.anchorId);
        if (!anchor) throw new NotFoundError("Anchor");

        const tree = await new TreeCache(this.anchors).get(anchor.id);
        const storedLeaf = tree.leaf(entry.leafIndex);
        const proof = tree.proof(entry.leafIndex);
        const recomputedDigest = payloadDigest(entry.payload);
        const recomputedLeaf = computeAuditLeaf({
            entryId: entry.id,
            kind: entry.kind,
            subjectId: entry.subjectId,
            occurredAt: entry.occurredAt,
            payloadDigest: entry.payloadDigest,
        });

        let onChain: { anchoredAt: Date | null; verified: boolean } | null = null;
        if (this.registry && anchor.status === AnchorStatus.CONFIRMED) {
            const [anchoredAt, verified] = await Promise.all([
                this.registry.anchoredAt(anchor.merkleRoot),
                this.registry.verifyLeaf(anchor.merkleRoot, storedLeaf, proof),
            ]);
            onChain = { anchoredAt, verified };
        }

        return {
            leafEncoding: AUDIT_LEAF_ENCODING,
            digestEncoding: AUDIT_DIGEST_ENCODING,
            entry: {
                id: entry.id,
                kind: entry.kind,
                subjectType: entry.subjectType,
                subjectId: entry.subjectId,
                occurredAt: entry.occurredAt,
                occurredAtMs: entry.occurredAt.getTime(),
                payload: entry.payload,
                payloadDigest: entry.payloadDigest,
            },
            leaf: storedLeaf,
            leafIndex: entry.leafIndex,
            proof,
            root: anchor.merkleRoot,
            /** false si le contenu de l'entrée a été modifié après l'ancrage. */
            payloadIntact: recomputedDigest === entry.payloadDigest,
            /** false si l'id, le type, le sujet, la date ou le digest ont été modifiés. */
            entryIntact: recomputedLeaf === storedLeaf,
            validProof: verifyProof(anchor.merkleRoot, storedLeaf, proof),
            onChain,
            anchor: anchorView(anchor, this.registry),
        };
    }
}
