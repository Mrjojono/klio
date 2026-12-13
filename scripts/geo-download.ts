/**
 * Télécharge les bases DB-IP Lite (ville et ASN, format MMDB, mises à jour chaque mois)
 * dans data/geo/. Licence CC BY 4.0 : créditer « IP geolocation by DB-IP » (https://db-ip.com).
 *
 *   bun run geo:download
 *   puis : GEO_PROVIDER=maxmind GEOIP_DB_PATH=data/geo/dbip-city-lite.mmdb GEOIP_ASN_DB_PATH=data/geo/dbip-asn-lite.mmdb
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

const DIR = new URL("../data/geo/", import.meta.url);
const KINDS = ["city", "asn"] as const;

function months(): string[] {
    const now = new Date();
    return [0, 1].map((back) => {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    });
}

async function download(kind: (typeof KINDS)[number]): Promise<string> {
    // Le fichier du mois n'existe qu'après sa publication : on essaie aussi le mois précédent.
    for (const month of months()) {
        const url = `https://download.db-ip.com/free/dbip-${kind}-lite-${month}.mmdb.gz`;
        const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
        if (res.status === 404) continue;
        if (!res.ok) throw new Error(`${url} responded ${res.status}`);
        const target = new URL(`dbip-${kind}-lite.mmdb`, DIR);
        const tmp = new URL(`dbip-${kind}-lite.mmdb.tmp`, DIR);
        await writeFile(tmp, gunzipSync(Buffer.from(await res.arrayBuffer())));
        await rename(tmp, target);
        return `${target.pathname} (${month})`;
    }
    throw new Error(`No DB-IP ${kind} lite database found for ${months().join(" or ")}.`);
}

await mkdir(DIR, { recursive: true });
for (const kind of KINDS) console.log(`✓ ${await download(kind)}`);
console.log(`
Set in .env:
  GEO_PROVIDER=maxmind
  GEOIP_DB_PATH=data/geo/dbip-city-lite.mmdb
  GEOIP_ASN_DB_PATH=data/geo/dbip-asn-lite.mmdb
License CC BY 4.0: credit "IP geolocation by DB-IP" (https://db-ip.com). Re-run monthly.`);
