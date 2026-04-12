import { createPublicClient, createWalletClient, http } from "viem";
import { hardhat } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
    const artifactPath = path.join(
        __dirname,
        "..",
        "artifacts",
        "contracts",
        "KlioRegistry.sol",
        "KlioRegistry.json",
    );

    if (!fs.existsSync(artifactPath)) {
        throw new Error(`Artifact not found at ${artifactPath}. Run hardhat compile first.`);
    }

    const artifactRaw = fs.readFileSync(artifactPath, "utf8");
    const artifact = JSON.parse(artifactRaw) as {
        abi: readonly unknown[];
        bytecode: string;
    };

    const rpcUrl = process.env.HARDHAT_RPC_URL ?? "http://127.0.0.1:8545";
    const privateKey = process.env.LINKPULSE_REGISTRY_ADMIN_KEY as `0x${string}`;

    if (!privateKey) {
        throw new Error("LINKPULSE_REGISTRY_ADMIN_KEY env var is required");
    }

    const account = privateKeyToAccount(privateKey);

    const walletClient = createWalletClient({
        chain: hardhat,
        transport: http(rpcUrl),
        account,
    });

    const publicClient = createPublicClient({
        chain: hardhat,
        transport: http(rpcUrl),
    });

    console.log("Deploying KlioRegistry with account:", account.address);

    const txHash = await walletClient.deployContract({
        abi: artifact.abi,
        bytecode: artifact.bytecode as `0x${string}`,
        args: [],
    });

    console.log("Deployment tx hash:", txHash);

    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    console.log("Contract deployed at:", receipt.contractAddress);
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
