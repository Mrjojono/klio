export enum AnchorStatus {
    COMMITTED = "COMMITTED",
    SUBMITTED = "SUBMITTED",
    CONFIRMED = "CONFIRMED",
}

export type Anchor = {
    id: string;
    merkleRoot: `0x${string}`;
    leafCount: number;
    fromClickedAt: Date;
    toClickedAt: Date;
    status: AnchorStatus;
    chainId: number | null;
    contractAddress: string | null;
    txHash: string | null;
    blockNumber: bigint | null;
    error: string | null;
    createdAt: Date;
    anchoredAt: Date | null;
    auditCount: number;
};
