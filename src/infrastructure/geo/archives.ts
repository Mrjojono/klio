import { gunzipSync, inflateRawSync } from "node:zlib";

/** Premier fichier `.mmdb` d'une archive .tar.gz (GeoLite2) ou .zip (IP2Location LITE). */
export function mmdbFrom(archive: Buffer): Buffer {
    const file = archive.readUInt16BE(0) === 0x1f8b ? fromTar(gunzipSync(archive)) : fromZip(archive);
    if (!file) throw new Error("No .mmdb file in the archive");
    return file;
}

const isMmdb = (name: string) => /\.mmdb$/i.test(name);

function fromTar(tar: Buffer): Buffer | null {
    for (let at = 0; at + 512 <= tar.length; ) {
        const name = tar.toString("utf8", at, at + 100).replace(/\0.*$/s, "");
        const size = parseInt(tar.toString("ascii", at + 124, at + 136).replace(/\0.*$/s, "").trim() || "0", 8);
        if (!Number.isFinite(size)) return null;
        if (isMmdb(name)) return tar.subarray(at + 512, at + 512 + size);
        at += 512 + Math.ceil(size / 512) * 512;
    }
    return null;
}

/** Lecture par le répertoire central, qui donne toujours les tailles. */
function fromZip(zip: Buffer): Buffer | null {
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end < 0) return null;
    let at = zip.readUInt32LE(end + 16);
    for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
        const [method, size, nameLength, extra, comment, start] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)];
        if (isMmdb(zip.toString("utf8", at + 46, at + 46 + nameLength))) {
            const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
            const body = zip.subarray(data, data + size);
            return method === 0 ? body : inflateRawSync(body);
        }
        at += 46 + nameLength + extra + comment;
    }
    return null;
}
