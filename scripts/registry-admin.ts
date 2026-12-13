import "dotenv/config";
import {
    BaseError,
    RawContractError,
    createPublicClient,
    decodeErrorResult,
    createWalletClient,
    encodeFunctionData,
    getAddress,
    http,
    type Address,
    type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as chains from "viem/chains";
import { ANCHOR_CHAINS } from "../src/config/env";
import { KlioRegistryAbi } from "../src/infrastructure/blockchain/KlioRegistryClient";

const USAGE = `KlioRegistry administration (owner / anchorer roles).

Usage: bun run scripts/registry-admin.ts <command> [arguments] [--send]

  status                           Owner, pending owner, state of known anchorers
  set-anchorer <address> on|off    Authorize or revoke an anchoring key
  rotate <new> <old>               Rotation: authorize the new key, then revoke the old one
  revoke <address>                 Emergency revocation (compromised key)
  transfer-ownership <address>     Step 1 of the transfer (to a Safe, for example)
  accept-ownership                 Step 2, called by the new owner

Without --send, transactions are only printed in Safe Transaction Builder format
(import them in the Safe app and have the quorum sign). With --send, they are
sent with KLIO_OWNER_KEY: only when the owner is a plain key (development).

Variables: KLIO_REGISTRY_ADDRESS, ANCHOR_CHAIN, ANCHOR_RPC_URL, KLIO_OWNER_KEY,
           KLIO_ANCHOR_ADDRESS / KLIO_ANCHOR_KEY (for status).`;

const args = process.argv.slice(2);
const send = args.includes("--send");
const [command, ...rest] = args.filter((a) => a !== "--send");
if (!command || command === "help" || command === "--help") {
    console.log(USAGE);
    process.exit(command ? 0 : 1);
}

const chainName = (process.env.ANCHOR_CHAIN ?? "hardhat") as (typeof ANCHOR_CHAINS)[number];
if (!ANCHOR_CHAINS.includes(chainName)) throw new Error(`Unknown ANCHOR_CHAIN: ${chainName}`);
const chain = chains[chainName];
if (!process.env.KLIO_REGISTRY_ADDRESS) throw new Error("KLIO_REGISTRY_ADDRESS is required");
const registry = getAddress(process.env.KLIO_REGISTRY_ADDRESS);
const transport = http(process.env.ANCHOR_RPC_URL);
const publicClient = createPublicClient({ chain, transport });

const read = <T>(functionName: "owner" | "pendingOwner" | "isAnchorer", fnArgs: unknown[] = []) =>
    publicClient.readContract({ address: registry, abi: KlioRegistryAbi, functionName, args: fnArgs } as never) as Promise<T>;

function addr(value: string | undefined, label: string): Address {
    if (!value) throw new Error(`${label} is missing.\n\n${USAGE}`);
    return getAddress(value);
}

type Call = { description: string; data: Hex };
const calls: Call[] = [];
const call = (description: string, data: Hex) => calls.push({ description, data });
const setAnchorer = (account: Address, enabled: boolean) =>
    encodeFunctionData({ abi: KlioRegistryAbi, functionName: "setAnchorer", args: [account, enabled] });

switch (command) {
    case "status": {
        const [owner, pending] = await Promise.all([read<Address>("owner"), read<Address>("pendingOwner")]);
        const code = await publicClient.getCode({ address: owner });
        console.log(`Contrat        : ${registry} (${chain.name}, ${chain.id})`);
        console.log(`Owner         : ${owner} ${code && code !== "0x" ? "(contract: multisig?)" : "(plain key: replace with a Safe in production)"}`);
        console.log(`Pending owner : ${pending === "0x0000000000000000000000000000000000000000" ? "none" : pending}`);
        const anchorers = [process.env.KLIO_ANCHOR_ADDRESS, process.env.KLIO_ANCHOR_KEY && privateKeyToAccount(process.env.KLIO_ANCHOR_KEY as Hex).address, ...rest]
            .filter(Boolean)
            .map((a) => getAddress(a as string));
        for (const a of new Set(anchorers)) console.log(`Anchorer ${a} : ${(await read<boolean>("isAnchorer", [a])) ? "authorized" : "revoked"}`);
        process.exit(0);
    }
    case "set-anchorer": {
        const account = addr(rest[0], "Address");
        if (rest[1] !== "on" && rest[1] !== "off") throw new Error("Expected: on or off");
        call(`setAnchorer(${account}, ${rest[1] === "on"})`, setAnchorer(account, rest[1] === "on"));
        break;
    }
    case "rotate": {
        const next = addr(rest[0], "New address");
        const old = addr(rest[1], "Old address");
        // Ordre important : jamais de période sans clé autorisée.
        call(`setAnchorer(${next}, true)`, setAnchorer(next, true));
        call(`setAnchorer(${old}, false)`, setAnchorer(old, false));
        break;
    }
    case "revoke": {
        const account = addr(rest[0], "Address");
        call(`setAnchorer(${account}, false)`, setAnchorer(account, false));
        break;
    }
    case "transfer-ownership": {
        const next = addr(rest[0], "Address");
        call(`transferOwnership(${next})`, encodeFunctionData({ abi: KlioRegistryAbi, functionName: "transferOwnership", args: [next] }));
        break;
    }
    case "accept-ownership":
        call("acceptOwnership()", encodeFunctionData({ abi: KlioRegistryAbi, functionName: "acceptOwnership" }));
        break;
    default:
        throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
}

if (!send) {
    // Format d'import du Safe Transaction Builder (app.safe.global → Transaction Builder → Load).
    const batch = {
        version: "1.0",
        chainId: String(chain.id),
        createdAt: Date.now(),
        meta: { name: `KlioRegistry: ${command}`, description: calls.map((c) => c.description).join(" ; ") },
        transactions: calls.map((c) => ({ to: registry, value: "0", data: c.data, contractMethod: null, contractInputsValues: null })),
    };
    console.log(JSON.stringify(batch, null, 2));
    process.exit(0);
}

const ownerKey = process.env.KLIO_OWNER_KEY as Hex | undefined;
if (!ownerKey) throw new Error("--send requires KLIO_OWNER_KEY (plain-key owner). For a Safe, omit --send.");
const account = privateKeyToAccount(ownerKey);
const wallet = createWalletClient({ chain, transport, account });
for (const c of calls) {
    let hash: Hex;
    try {
        // Simulation d'abord : l'erreur du contrat (NotOwner…) est décodée lisiblement.
        await publicClient.call({ account, to: registry, data: c.data });
        hash = await wallet.sendTransaction({ to: registry, data: c.data, chain, account });
    } catch (err) {
        const raw = err instanceof BaseError ? (err.walk((e) => e instanceof RawContractError) as RawContractError | null) : null;
        const data = typeof raw?.data === "string" ? raw.data : raw?.data?.data;
        let reason = err instanceof BaseError ? err.shortMessage : String(err);
        if (data) {
            try {
                reason = decodeErrorResult({ abi: KlioRegistryAbi, data }).errorName;
            } catch {}
        }
        console.error(`${c.description} refused: ${reason}`);
        if ((await read<Address>("owner")) !== account.address) console.error(`(${account.address} is not the contract owner)`);
        process.exit(1);
    }
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${c.description}: transaction ${hash} reverted`);
    console.log(`${c.description} → ${hash} (bloc ${receipt.blockNumber})`);
}
