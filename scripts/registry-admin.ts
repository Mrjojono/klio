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

const USAGE = `Administration de KlioRegistry (rôles owner / anchorer).

Usage : bun run scripts/registry-admin.ts <commande> [arguments] [--send]

  status                           Owner, owner en attente, état des anchorers connus
  set-anchorer <adresse> on|off    Autoriser ou révoquer une clé d'ancrage
  rotate <nouvelle> <ancienne>     Rotation : autorise la nouvelle clé puis révoque l'ancienne
  revoke <adresse>                 Révocation d'urgence (clé compromise)
  transfer-ownership <adresse>     Étape 1 du transfert (vers un Safe, par exemple)
  accept-ownership                 Étape 2, appelée par le nouvel owner

Sans --send, les transactions sont seulement affichées au format Safe Transaction Builder
(à importer dans l'app Safe et à faire signer par le quorum). Avec --send, elles sont
envoyées avec KLIO_OWNER_KEY : uniquement si l'owner est une clé simple (développement).

Variables : KLIO_REGISTRY_ADDRESS, ANCHOR_CHAIN, ANCHOR_RPC_URL, KLIO_OWNER_KEY,
            KLIO_ANCHOR_ADDRESS / KLIO_ANCHOR_KEY (pour status).`;

const args = process.argv.slice(2);
const send = args.includes("--send");
const [command, ...rest] = args.filter((a) => a !== "--send");
if (!command || command === "help" || command === "--help") {
    console.log(USAGE);
    process.exit(command ? 0 : 1);
}

const chainName = (process.env.ANCHOR_CHAIN ?? "hardhat") as (typeof ANCHOR_CHAINS)[number];
if (!ANCHOR_CHAINS.includes(chainName)) throw new Error(`ANCHOR_CHAIN inconnu : ${chainName}`);
const chain = chains[chainName];
if (!process.env.KLIO_REGISTRY_ADDRESS) throw new Error("KLIO_REGISTRY_ADDRESS est requis");
const registry = getAddress(process.env.KLIO_REGISTRY_ADDRESS);
const transport = http(process.env.ANCHOR_RPC_URL);
const publicClient = createPublicClient({ chain, transport });

const read = <T>(functionName: "owner" | "pendingOwner" | "isAnchorer", fnArgs: unknown[] = []) =>
    publicClient.readContract({ address: registry, abi: KlioRegistryAbi, functionName, args: fnArgs } as never) as Promise<T>;

function addr(value: string | undefined, label: string): Address {
    if (!value) throw new Error(`${label} manquante.\n\n${USAGE}`);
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
        console.log(`Owner          : ${owner} ${code && code !== "0x" ? "(contrat : multisig ?)" : "(clé simple : à remplacer par un Safe en production)"}`);
        console.log(`Owner en attente : ${pending === "0x0000000000000000000000000000000000000000" ? "aucun" : pending}`);
        const anchorers = [process.env.KLIO_ANCHOR_ADDRESS, process.env.KLIO_ANCHOR_KEY && privateKeyToAccount(process.env.KLIO_ANCHOR_KEY as Hex).address, ...rest]
            .filter(Boolean)
            .map((a) => getAddress(a as string));
        for (const a of new Set(anchorers)) console.log(`Anchorer ${a} : ${(await read<boolean>("isAnchorer", [a])) ? "autorisé" : "révoqué"}`);
        process.exit(0);
    }
    case "set-anchorer": {
        const account = addr(rest[0], "Adresse");
        if (rest[1] !== "on" && rest[1] !== "off") throw new Error("Attendu : on ou off");
        call(`setAnchorer(${account}, ${rest[1] === "on"})`, setAnchorer(account, rest[1] === "on"));
        break;
    }
    case "rotate": {
        const next = addr(rest[0], "Nouvelle adresse");
        const old = addr(rest[1], "Ancienne adresse");
        // Ordre important : jamais de période sans clé autorisée.
        call(`setAnchorer(${next}, true)`, setAnchorer(next, true));
        call(`setAnchorer(${old}, false)`, setAnchorer(old, false));
        break;
    }
    case "revoke": {
        const account = addr(rest[0], "Adresse");
        call(`setAnchorer(${account}, false)`, setAnchorer(account, false));
        break;
    }
    case "transfer-ownership": {
        const next = addr(rest[0], "Adresse");
        call(`transferOwnership(${next})`, encodeFunctionData({ abi: KlioRegistryAbi, functionName: "transferOwnership", args: [next] }));
        break;
    }
    case "accept-ownership":
        call("acceptOwnership()", encodeFunctionData({ abi: KlioRegistryAbi, functionName: "acceptOwnership" }));
        break;
    default:
        throw new Error(`Commande inconnue : ${command}\n\n${USAGE}`);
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
if (!ownerKey) throw new Error("--send nécessite KLIO_OWNER_KEY (owner à clé simple). Pour un Safe, omettre --send.");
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
        console.error(`${c.description} refusé : ${reason}`);
        if ((await read<Address>("owner")) !== account.address) console.error(`(${account.address} n'est pas l'owner du contrat)`);
        process.exit(1);
    }
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${c.description} : transaction ${hash} annulée`);
    console.log(`${c.description} → ${hash} (bloc ${receipt.blockNumber})`);
}
