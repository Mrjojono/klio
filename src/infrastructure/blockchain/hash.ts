import { keccak256, toHex } from "viem";

export function hashSnapshot(snapshot: unknown): `0x${string}` {
   
    const json = JSON.stringify(snapshot);
    return keccak256(toHex(Buffer.from(json, "utf8")));
}