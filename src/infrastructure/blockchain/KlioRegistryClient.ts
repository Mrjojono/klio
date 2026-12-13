import {
    createPublicClient,
    createWalletClient,
    getAddress,
    http,
    zeroAddress,
    type Account,
    type Address,
    type Chain,
    type Hex,
    type PublicClient,
    type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as chains from "viem/chains";
import type { ANCHOR_CHAINS } from "../../config/env";
import type {
    AnchorReceipt,
    IAnchorRegistry,
    IRegistryMonitor,
    RegistryEvent,
    RegistryRoles,
} from "../../domain/services";

export const KlioRegistryAbi = [
    {
        type: "constructor",
        stateMutability: "nonpayable",
        inputs: [
            { name: "initialOwner", type: "address" },
            { name: "initialAnchorer", type: "address" },
        ],
    },
    {
        type: "function",
        name: "anchorRoot",
        stateMutability: "nonpayable",
        inputs: [
            { name: "root", type: "bytes32" },
            { name: "leafCount", type: "uint256" },
        ],
        outputs: [],
    },
    {
        type: "function",
        name: "anchoredAt",
        stateMutability: "view",
        inputs: [{ name: "root", type: "bytes32" }],
        outputs: [{ name: "", type: "uint256" }],
    },
    {
        type: "function",
        name: "anchoredBy",
        stateMutability: "view",
        inputs: [{ name: "root", type: "bytes32" }],
        outputs: [{ name: "", type: "address" }],
    },
    {
        type: "function",
        name: "verifyLeaf",
        stateMutability: "view",
        inputs: [
            { name: "root", type: "bytes32" },
            { name: "leaf", type: "bytes32" },
            { name: "proof", type: "bytes32[]" },
        ],
        outputs: [{ name: "", type: "bool" }],
    },
    { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
    {
        type: "function",
        name: "pendingOwner",
        stateMutability: "view",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
    },
    {
        type: "function",
        name: "isAnchorer",
        stateMutability: "view",
        inputs: [{ name: "account", type: "address" }],
        outputs: [{ name: "", type: "bool" }],
    },
    {
        type: "function",
        name: "setAnchorer",
        stateMutability: "nonpayable",
        inputs: [
            { name: "account", type: "address" },
            { name: "enabled", type: "bool" },
        ],
        outputs: [],
    },
    {
        type: "function",
        name: "transferOwnership",
        stateMutability: "nonpayable",
        inputs: [{ name: "newOwner", type: "address" }],
        outputs: [],
    },
    { type: "function", name: "acceptOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
    { type: "error", name: "NotOwner", inputs: [] },
    { type: "error", name: "NotAnchorer", inputs: [] },
    { type: "error", name: "NotPendingOwner", inputs: [] },
    { type: "error", name: "ZeroAddress", inputs: [] },
    { type: "error", name: "EmptyRoot", inputs: [] },
    { type: "error", name: "AlreadyAnchored", inputs: [{ name: "root", type: "bytes32" }] },
    {
        type: "event",
        name: "RootAnchored",
        anonymous: false,
        inputs: [
            { name: "root", type: "bytes32", indexed: true },
            { name: "index", type: "uint256", indexed: true },
            { name: "anchorer", type: "address", indexed: true },
            { name: "leafCount", type: "uint256", indexed: false },
            { name: "timestamp", type: "uint256", indexed: false },
        ],
    },
    {
        type: "event",
        name: "AnchorerUpdated",
        anonymous: false,
        inputs: [
            { name: "account", type: "address", indexed: true },
            { name: "enabled", type: "bool", indexed: false },
        ],
    },
    {
        type: "event",
        name: "OwnershipTransferStarted",
        anonymous: false,
        inputs: [
            { name: "previousOwner", type: "address", indexed: true },
            { name: "newOwner", type: "address", indexed: true },
        ],
    },
    {
        type: "event",
        name: "OwnershipTransferred",
        anonymous: false,
        inputs: [
            { name: "previousOwner", type: "address", indexed: true },
            { name: "newOwner", type: "address", indexed: true },
        ],
    },
] as const;

export type AnchorSigner =
    | { kind: "key"; privateKey: Hex }
    /** Signataire distant (Web3Signer + KMS/HSM, Clef…) : reçoit eth_sendTransaction, garde la clé. */
    | { kind: "remote"; url: string; address: Address };

export type RegistryConfig = {
    chain: (typeof ANCHOR_CHAINS)[number];
    rpcUrl?: string;
    address: Hex;
    signer: AnchorSigner;
};

export class KlioRegistryClient implements IAnchorRegistry, IRegistryMonitor {
    readonly chainId: number;
    readonly contractAddress: Hex;
    readonly anchorerAddress: Address;
    readonly explorerTxUrl: ((txHash: string) => string) | null;
    private readonly publicClient: PublicClient;
    private readonly walletClient: WalletClient;
    private readonly account: Account | Address;
    private readonly chain: Chain;

    constructor(config: RegistryConfig) {
        this.chain = chains[config.chain];
        this.chainId = this.chain.id;
        this.contractAddress = config.address;
        const explorer = this.chain.blockExplorers?.default.url;
        this.explorerTxUrl = explorer ? (tx) => `${explorer}/tx/${tx}` : null;

        const transport = http(config.rpcUrl);
        this.publicClient = createPublicClient({ chain: this.chain, transport });
        if (config.signer.kind === "key") {
            const account = privateKeyToAccount(config.signer.privateKey);
            this.account = account;
            this.anchorerAddress = account.address;
            this.walletClient = createWalletClient({ chain: this.chain, transport, account });
        } else {
            // Compte JSON-RPC : viem envoie eth_sendTransaction au signataire, qui signe et relaie.
            this.account = getAddress(config.signer.address);
            this.anchorerAddress = this.account;
            this.walletClient = createWalletClient({ chain: this.chain, transport: http(config.signer.url) });
        }
    }

    async anchorRoot(root: Hex, leafCount: number): Promise<{ txHash: Hex }> {
        const txHash = await this.walletClient.writeContract({
            chain: this.chain,
            account: this.account,
            address: this.contractAddress,
            abi: KlioRegistryAbi,
            functionName: "anchorRoot",
            args: [root, BigInt(leafCount)],
        });
        return { txHash };
    }

    async waitForReceipt(txHash: Hex): Promise<AnchorReceipt> {
        const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
        if (receipt.status !== "success") throw new Error(`Anchor transaction ${txHash} reverted`);
        const block = await this.publicClient.getBlock({ blockNumber: receipt.blockNumber });
        return { blockNumber: receipt.blockNumber, anchoredAt: new Date(Number(block.timestamp) * 1000) };
    }

    async anchoredAt(root: Hex): Promise<Date | null> {
        const ts = await this.read("anchoredAt", [root]);
        return ts === 0n ? null : new Date(Number(ts) * 1000);
    }

    async verifyLeaf(root: Hex, leaf: Hex, proof: Hex[]): Promise<boolean> {
        return this.read("verifyLeaf", [root, leaf, proof]);
    }

    // --- Surveillance -----------------------------------------------------------------

    latestBlock(): Promise<bigint> {
        // viem garde le numéro de bloc en cache quelques secondes par défaut.
        return this.publicClient.getBlockNumber({ cacheTime: 0 });
    }

    async roles(): Promise<RegistryRoles> {
        const [owner, pendingOwner, anchorerEnabled] = await Promise.all([
            this.read("owner", []),
            this.read("pendingOwner", []),
            this.read("isAnchorer", [this.anchorerAddress]),
        ]);
        return {
            owner,
            pendingOwner: pendingOwner === zeroAddress ? null : pendingOwner,
            anchorer: this.anchorerAddress,
            anchorerEnabled,
        };
    }

    async events(fromBlock: bigint, toBlock: bigint): Promise<RegistryEvent[]> {
        const logs = await this.publicClient.getContractEvents({
            address: this.contractAddress,
            abi: KlioRegistryAbi,
            fromBlock,
            toBlock,
            strict: true,
        });
        const out: RegistryEvent[] = [];
        for (const log of logs) {
            const base = { blockNumber: log.blockNumber, txHash: log.transactionHash, logIndex: log.logIndex };
            switch (log.eventName) {
                case "RootAnchored":
                    out.push({ ...base, type: "RootAnchored", ...log.args });
                    break;
                case "AnchorerUpdated":
                    out.push({ ...base, type: "AnchorerUpdated", ...log.args });
                    break;
                case "OwnershipTransferStarted":
                    out.push({ ...base, type: "OwnershipTransferStarted", ...log.args });
                    break;
                case "OwnershipTransferred":
                    out.push({ ...base, type: "OwnershipTransferred", ...log.args });
                    break;
            }
        }
        return out;
    }

    private read<F extends "anchoredAt" | "anchoredBy" | "verifyLeaf" | "owner" | "pendingOwner" | "isAnchorer">(
        functionName: F,
        args: unknown[],
    ) {
        return this.publicClient.readContract({
            address: this.contractAddress,
            abi: KlioRegistryAbi,
            functionName,
            args,
        } as never) as Promise<
            F extends "anchoredAt" ? bigint : F extends "verifyLeaf" | "isAnchorer" ? boolean : Address
        >;
    }
}
