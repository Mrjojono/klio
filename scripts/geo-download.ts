/**
 * Télécharge les bases d'adresses IP dans data/geo/ (format MMDB) :
 * - DB-IP Lite, ville et ASN : sans compte ;
 * - GeoLite2 City : MAXMIND_ACCOUNT_ID et MAXMIND_LICENSE_KEY (compte gratuit sur maxmind.com) ;
 * - IP2Location LITE DB11 : IP2LOCATION_TOKEN (compte gratuit sur lite.ip2location.com).
 * Une base sans identifiants est ignorée. Klio combine celles qui sont présentes.
 *
 *   bun run geo:download [fichier de variables]
 *
 * À relancer chaque mois : GeoLite2 impose d'effacer une version remplacée depuis 30 jours.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { Reader } from "maxmind";
import { mmdbFrom } from "../src/infrastructure/geo/archives";

const DIR = new URL("../data/geo/", import.meta.url);
const env: Record<string, string | undefined> = { ...process.env };
if (process.argv[2]) {
    const text = await readFile(process.argv[2], "utf8").catch(() => "");
    for (const [, key, value] of text.matchAll(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\r\n]*)"?\s*$/gm)) env[key!] = value;
}

const months = [0, 1].map((back) => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
});

/** `name` seulement dans les messages : une adresse peut contenir un jeton. */
async function get(name: string, url: string, headers?: Record<string, string>): Promise<Buffer | null> {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(180_000) }).catch(() => {
        throw new Error(`${name}: download failed`);
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${name}: server responded ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

/** Le fichier n'est remplacé que si le nouveau se lit. */
async function save(name: string, file: string, data: Buffer | null) {
    if (!data) throw new Error(`${name}: not found`);
    const type = new Reader(data).metadata.databaseType;
    const target = new URL(file, DIR);
    await writeFile(new URL(`${file}.tmp`, DIR), data);
    await rename(new URL(`${file}.tmp`, DIR), target);
    console.log(`✓ ${name}: ${target.pathname} (${type})`);
}

async function dbip(kind: "city" | "asn") {
    // Le fichier du mois n'existe qu'après sa publication : on essaie aussi le mois précédent.
    for (const month of months) {
        const data = await get("DB-IP", `https://download.db-ip.com/free/dbip-${kind}-lite-${month}.mmdb.gz`);
        if (data) return save(`DB-IP Lite ${kind} ${month}`, `dbip-${kind}-lite.mmdb`, gunzipSync(data));
    }
    throw new Error(`DB-IP Lite ${kind}: not found for ${months.join(" or ")}`);
}

async function geolite() {
    const { MAXMIND_ACCOUNT_ID: id, MAXMIND_LICENSE_KEY: key } = env;
    if (!id || !key) return console.log("- GeoLite2: skipped (set MAXMIND_ACCOUNT_ID and MAXMIND_LICENSE_KEY)");
    const data = await get("GeoLite2", "https://download.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz", {
        authorization: `Basic ${Buffer.from(`${id}:${key}`).toString("base64")}`,
    });
    await save("GeoLite2 City", "geolite2-city.mmdb", data && mmdbFrom(data));
}

async function ip2location() {
    const token = env.IP2LOCATION_TOKEN;
    if (!token) return console.log("- IP2Location LITE: skipped (set IP2LOCATION_TOKEN)");
    const data = await get("IP2Location LITE", `https://www.ip2location.com/download?token=${encodeURIComponent(token)}&file=DB11LITEMMDB`);
    // Un jeton refusé donne une courte page de texte, pas une erreur HTTP.
    if (data && data.length < 10_000) throw new Error("IP2Location LITE: download refused (token or daily quota)");
    await save("IP2Location LITE DB11", "ip2location-city.mmdb", data && mmdbFrom(data));
}

await mkdir(DIR, { recursive: true });
// Une base en échec n'empêche pas les autres.
const results = await Promise.allSettled([dbip("city"), dbip("asn"), geolite(), ip2location()]);
const failures = results.filter((r) => r.status === "rejected");
for (const f of failures) console.error(`✗ ${(f.reason as Error).message}`);
console.log("Set GEO_PROVIDER=maxmind, GEOIP_DB_PATH=data/geo/dbip-city-lite.mmdb and GEOIP_ASN_DB_PATH=data/geo/dbip-asn-lite.mmdb. Other databases found in data/geo are added by themselves.");
if (failures.length) process.exit(1);
