import { createPublicClient, createWalletClient, http, type Hex, decodeEventLog, encodeFunctionData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

// ABI minimal pour notre contrat
const KlioRegistryAbi = [
    {
        type: "function",
        name: "anchorHash",
        stateMutability: "nonpayable",
        inputs: [
            { name: "hash", type: "bytes32" },
            { name: "linkCode", type: "string" },
        ],
        outputs: [],
    },
    {
        type: "event",
        name: "HashAnchored",
        inputs: [
            { name: "hash", type: "bytes32", indexed: true },
            { name: "linkCode", type: "string", indexed: false },
            { name: "timestamp", type: "uint256", indexed: false },
        ],
        anonymous: false,
    },
] as const;


const RPC_URL = process.env.HARDHAT_RPC_URL ?? "http://127.0.0.1:8545";


const CONTRACT_ADDRESS = process.env.LINKPULSE_REGISTRY_ADDRESS as Hex;

const PRIVATE_KEY = process.env.LINKPULSE_REGISTRY_ADMIN_KEY as Hex;

if (!CONTRACT_ADDRESS) {
    throw new Error("LINKPULSE_REGISTRY_ADDRESS env var is required");
}
if (!PRIVATE_KEY) {
    throw new Error("LINKPULSE_REGISTRY_ADMIN_KEY env var is required");
}

const account = privateKeyToAccount(PRIVATE_KEY);

const publicClient = createPublicClient({
    chain: hardhat,
    transport: http(RPC_URL),
});

const walletClient = createWalletClient({
    chain: hardhat,
    transport: http(RPC_URL),
    account,
});

export class KlioRegistryClient {
    async anchorHash(hash: Hex, linkCode: string): Promise<Hex> {
        // encode + send la tx
        const txHash = await walletClient.writeContract({
            abi: KlioRegistryAbi,
            address: CONTRACT_ADDRESS,
            functionName: "anchorHash",
            args: [hash, linkCode],
        });

        // Optionnel : attendre le receipt
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        console.log("Anchor tx mined in block", receipt.blockNumber);
        return txHash;
    }
}