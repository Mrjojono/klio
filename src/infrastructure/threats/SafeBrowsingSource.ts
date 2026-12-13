import type { IThreatSource, ThreatMatch } from "../../domain/services";

/** Google Safe Browsing v4 (Lookup API). Une erreur marque l'analyse incomplète. */
export class SafeBrowsingSource implements IThreatSource {
    readonly name = "safebrowsing";

    constructor(
        private readonly apiKey: string,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async check(urls: string[]): Promise<ThreatMatch[]> {
        if (urls.length === 0) return [];
        const res = await this.fetchImpl(
            `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(this.apiKey)}`,
            {
                method: "POST",
                headers: { "content-type": "application/json" },
                signal: AbortSignal.timeout(5_000),
                body: JSON.stringify({
                    client: { clientId: "klio", clientVersion: "2.0.0" },
                    threatInfo: {
                        threatTypes: ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"],
                        platformTypes: ["ANY_PLATFORM"],
                        threatEntryTypes: ["URL"],
                        threatEntries: urls.map((url) => ({ url })),
                    },
                }),
            },
        );
        if (!res.ok) throw new Error(`Safe Browsing responded ${res.status}`);
        const data = (await res.json()) as { matches?: { threatType: string; threat?: { url?: string } }[] };
        return (data.matches ?? []).map((m) => ({
            source: this.name,
            code: `safebrowsing_${m.threatType.toLowerCase()}`,
            critical: true,
            score: 100,
            detail: `Google Safe Browsing : ${m.threatType}${m.threat?.url ? ` (${m.threat.url})` : ""}`,
        }));
    }
}
