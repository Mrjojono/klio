/**
 * Revérifie un rapport de preuves Klio, sans contacter Klio.
 *   bun run evidence:verify rapport.json [--rpc URL --contract 0x…]
 * Sans --rpc, seule la cohérence du fichier est vérifiée : rien ne prouve que ses racines ont été
 * publiées. Avec --rpc, chaque racine est cherchée dans le contrat KlioRegistry. Donner --contract
 * depuis une source indépendante du fichier.
 */
import { createPublicClient, http, type Hex } from "viem";
import { EVIDENCE_FORMAT, verifyEvidence } from "../src/shared/evidence";

const [file, ...args] = process.argv.slice(2);
const option = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
};
if (!file) {
    console.error("Usage: bun run evidence:verify <report.json> [--rpc URL --contract 0x…]");
    process.exit(2);
}

const report = await Bun.file(file).json();
if (report?.format !== EVIDENCE_FORMAT) {
    console.error(`Not a ${EVIDENCE_FORMAT} report.`);
    process.exit(2);
}
const result = verifyEvidence(report);
for (const r of [...result.clicks, ...result.history]) {
    if (r.verdict === "altered") console.log(`ALTERED  ${r.id}`);
}
console.log(`${result.intact} intact, ${result.altered} altered, ${result.pending} not yet anchored.`);

let missing = 0;
const rpc = option("rpc");
if (rpc) {
    const address = (option("contract") ?? report.registry?.contractAddress) as Hex | undefined;
    if (!address) {
        console.error("No contract address: pass --contract.");
        process.exit(2);
    }
    if (!option("contract")) console.log(`Warning: contract address ${address} comes from the report itself.`);
    const client = createPublicClient({ transport: http(rpc) });
    const abi = [{ type: "function", name: "anchoredAt", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "uint256" }] }] as const;
    for (const anchor of report.anchors) {
        const at = await client.readContract({ address, abi, functionName: "anchoredAt", args: [anchor.merkleRoot] });
        if (at === 0n) missing++;
        console.log(`${at === 0n ? "NOT FOUND" : `anchored ${new Date(Number(at) * 1000).toISOString()}`}  ${anchor.merkleRoot}`);
    }
} else {
    console.log("No --rpc: the file is consistent with itself, but nothing here proves when it was sealed.");
}
process.exit(result.altered || missing ? 1 : 0);
