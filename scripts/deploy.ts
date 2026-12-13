import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, getAddress, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as chains from "viem/chains";
import { ANCHOR_CHAINS } from "../src/config/env";

/**
 * Déploie KlioRegistry.
 *   KLIO_DEPLOYER_KEY     clé qui paie le déploiement (jetable ; défaut : KLIO_REGISTRY_ADMIN_KEY)
 *   KLIO_REGISTRY_OWNER   owner : adresse du Safe multisig (défaut : le déployeur, à éviter en production)
 *   KLIO_ANCHOR_ADDRESS   anchorer : adresse du serveur (défaut : adresse de KLIO_ANCHOR_KEY, sinon le déployeur)
 */
const artifactPath = path.join(import.meta.dir, "..", "artifacts", "contracts", "KlioRegistry.sol", "KlioRegistry.json");
if (!fs.existsSync(artifactPath)) {
    throw new Error(`Artifact introuvable (${artifactPath}). Lance d'abord ./hh.sh compile.`);
}
const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8")) as { abi: readonly unknown[]; bytecode: Hex };

const chainName = (process.env.ANCHOR_CHAIN ?? "hardhat") as (typeof ANCHOR_CHAINS)[number];
if (!ANCHOR_CHAINS.includes(chainName)) throw new Error(`ANCHOR_CHAIN inconnu : ${chainName}`);
const chain = chains[chainName];

const deployerKey = (process.env.KLIO_DEPLOYER_KEY ?? process.env.KLIO_REGISTRY_ADMIN_KEY) as Hex | undefined;
if (!deployerKey) throw new Error("KLIO_DEPLOYER_KEY (ou --key) est requis");
const deployer = privateKeyToAccount(deployerKey);

const owner: Address = process.env.KLIO_REGISTRY_OWNER ? getAddress(process.env.KLIO_REGISTRY_OWNER) : deployer.address;
const anchorer: Address = process.env.KLIO_ANCHOR_ADDRESS
    ? getAddress(process.env.KLIO_ANCHOR_ADDRESS)
    : process.env.KLIO_ANCHOR_KEY
      ? privateKeyToAccount(process.env.KLIO_ANCHOR_KEY as Hex).address
      : deployer.address;

const transport = http(process.env.ANCHOR_RPC_URL);
const wallet = createWalletClient({ chain, transport, account: deployer });
const publicClient = createPublicClient({ chain, transport });

console.log(`Déploiement de KlioRegistry sur ${chain.name} (${chain.id})`);
console.log(`  déployeur : ${deployer.address}\n  owner     : ${owner}\n  anchorer  : ${anchorer}`);
if (owner === anchorer) {
    console.warn("\n⚠ owner = anchorer : la clé du serveur peut aussi administrer le contrat.");
    console.warn("  En production, KLIO_REGISTRY_OWNER doit être un Safe multisig.\n");
}

const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args: [owner, anchorer] });
const receipt = await publicClient.waitForTransactionReceipt({ hash });
console.log(`Transaction : ${hash}`);
console.log(`Contrat déployé : ${receipt.contractAddress} (bloc ${receipt.blockNumber})`);
console.log(`\nAjoute dans .env :\nKLIO_REGISTRY_ADDRESS=${receipt.contractAddress}\nKLIO_REGISTRY_FROM_BLOCK=${receipt.blockNumber}`);
