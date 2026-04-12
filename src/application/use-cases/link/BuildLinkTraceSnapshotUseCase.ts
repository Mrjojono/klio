import type { ILinkRepository } from "../../../domain/repositories/ILinkRepository";
import type { IClickRepository } from "../../../domain/repositories/IClickRepository";

type CountryCount = { country: string; count: number };
type RefererCount = { referer: string; count: number };

export type LinkTraceSnapshot = {
    linkCode: string;
    totalClicks: number;
    clicksByCountry: CountryCount[];
    topReferers: RefererCount[];
    generatedAt: string;
};

export class BuildLinkTraceSnapshotUseCase {
    constructor(
        private linkRepository: ILinkRepository,
        private clickRepository: IClickRepository,
    ) {}

    async execute(code: string): Promise<LinkTraceSnapshot> {
        const link = await this.linkRepository.findByCode(code);
        if (!link) {
            throw new Error("LINK_NOT_FOUND");
        }

        const events = await this.clickRepository.findByLinkId(link.id);
        const totalClicks = events.length;
        const generatedAt = new Date().toISOString();

        const countryMap = new Map<string, number>();
        const refererMap = new Map<string, number>();

        for (const ev of events) {
            const country = ev.country ?? "UNKNOWN";
            countryMap.set(country, (countryMap.get(country) ?? 0) + 1);

            let ref = ev.referer ?? "DIRECT";
            if (ref !== "DIRECT") {
                try {
                    const url = new URL(ref);
                    ref = url.hostname;
                } catch {
                    // garde ref tel quel
                }
            }
            refererMap.set(ref, (refererMap.get(ref) ?? 0) + 1);
        }

        const clicksByCountry: CountryCount[] = Array.from(countryMap.entries())
            .map(([country, count]) => ({ country, count }))
            .sort((a, b) => b.count - a.count);

        const topReferers: RefererCount[] = Array.from(refererMap.entries())
            .map(([referer, count]) => ({ referer, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 10);

        return {
            linkCode: link.code,
            totalClicks,
            clicksByCountry,
            topReferers,
            generatedAt,
        };
    }
}