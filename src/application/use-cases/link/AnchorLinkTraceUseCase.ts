import type { ILinkRepository } from "../../../domain/repositories/ILinkRepository";
import type { IClickRepository } from "../../../domain/repositories/IClickRepository";
import { BuildLinkTraceSnapshotUseCase } from "./BuildLinkTraceSnapshotUseCase";
import { KlioRegistryClient } from "../../../infrastructure/blockchain/KlioRegistryClient.ts";
import { hashSnapshot } from "../../../infrastructure/blockchain/hash";

type AnchorLinkTraceInput = {
    code: string;
};

type AnchorLinkTraceOutput = {
    linkCode: string;
    snapshotHash: `0x${string}`;
    txHash: `0x${string}`;
};

export class AnchorLinkTraceUseCase {
    private buildSnapshot: BuildLinkTraceSnapshotUseCase;
    private registryClient: KlioRegistryClient;

    constructor(
        linkRepository: ILinkRepository,
        clickRepository: IClickRepository,
    ) {
        this.buildSnapshot = new BuildLinkTraceSnapshotUseCase(
            linkRepository,
            clickRepository,
        );
        this.registryClient = new KlioRegistryClient();
    }

    async execute(input: AnchorLinkTraceInput): Promise<AnchorLinkTraceOutput> {
        const snapshot = await this.buildSnapshot.execute(input.code);

        const snapshotHash = hashSnapshot(snapshot);

        const txHash = await this.registryClient.anchorHash(
            snapshotHash,
            snapshot.linkCode,
        );

        return {
            linkCode: snapshot.linkCode,
            snapshotHash,
            txHash,
        };
    }
}