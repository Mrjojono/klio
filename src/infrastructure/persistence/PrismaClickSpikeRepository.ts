import { type ClickAlertSettings as SettingsRow, type PrismaClient } from "@prisma/client";
import type { ClickAlertSettings, ClickSpike, ClickSpikeView, SpikeCandidate } from "../../domain/clickSpikes";
import type { ClickSpikeQuery, IClickSpikeRepository, NewClickSpike, Page, SpikeOrigins } from "../../domain/repositories";
import { isUniqueViolation, paginate } from "./mappers";

const DAY_MS = 86_400_000;
const COMPARED_DAYS = 7;
const LINK = { link: { select: { code: true, title: true, targetUrl: true } } } as const;

const settingsOf = (r: SettingsRow): ClickAlertSettings => ({
    enabled: r.enabled,
    factor: r.factor,
    minClicks: r.minClicks,
    emailAdmins: r.emailAdmins,
});

function spikeOf<T extends { openLinkId: string | null }>({ openLinkId: _, ...spike }: T): Omit<T, "openLinkId"> {
    return spike;
}

export class PrismaClickSpikeRepository implements IClickSpikeRepository {
    constructor(private readonly prisma: PrismaClient) {}

    /**
     * Liens au-dessus du minimum de leur workspace. Le trafic d'avant vient des agrégats
     * quotidiens, complétés par les clics bruts du jour : coût borné quel que soit le volume.
     */
    async candidates(from: Date, to: Date): Promise<SpikeCandidate[]> {
        const today = new Date(Math.floor(from.getTime() / DAY_MS) * DAY_MS);
        const since = new Date(today.getTime() - COMPARED_DAYS * DAY_MS);
        const rows = await this.prisma.$queryRaw<(Omit<SpikeCandidate, "settings"> & ClickAlertSettings)[]>`
            SELECT w."linkId", s."workspaceId", w.clicks, w."botClicks",
                   s."enabled", s."factor", s."minClicks", s."emailAdmins",
                   GREATEST(l."createdAt", ${since}) AS "previousSince",
                   (COALESCE((SELECT SUM(d."clicks") FROM "ClickDaily" d
                              WHERE d."linkId" = w."linkId" AND d."day" >= ${since}::date AND d."day" < ${today}::date), 0)
                    + (SELECT COUNT(*) FROM "ClickEvent" e
                       WHERE e."linkId" = w."linkId" AND e."clickedAt" >= ${today} AND e."clickedAt" < ${from}))::int AS "previousClicks"
            FROM "ClickAlertSettings" s
            JOIN LATERAL (
                SELECT c."linkId", COUNT(*)::int AS clicks, COUNT(*) FILTER (WHERE c."isBot")::int AS "botClicks"
                FROM "ClickEvent" c
                WHERE c."workspaceId" = s."workspaceId" AND c."clickedAt" >= ${from} AND c."clickedAt" < ${to}
                GROUP BY c."linkId"
                HAVING COUNT(*) >= s."minClicks"
            ) w ON true
            JOIN "Link" l ON l."id" = w."linkId"
            WHERE s."enabled"`;
        return rows.map(({ enabled, factor, minClicks, emailAdmins, ...r }) => ({ ...r, settings: { enabled, factor, minClicks, emailAdmins } }));
    }

    async activeFor(linkIds: string[]): Promise<ClickSpike[]> {
        if (!linkIds.length) return [];
        return (await this.prisma.clickSpike.findMany({ where: { openLinkId: { in: linkIds } } })).map(spikeOf);
    }

    async origins(linkId: string, from: Date, to: Date): Promise<SpikeOrigins> {
        const [row] = await this.prisma.$queryRaw<SpikeOrigins[]>`
            SELECT mode() WITHIN GROUP (ORDER BY "country") AS "topCountry",
                   mode() WITHIN GROUP (ORDER BY "refererHost") AS "topReferer",
                   mode() WITHIN GROUP (ORDER BY "asOrg") AS "topNetwork"
            FROM "ClickEvent" WHERE "linkId" = ${linkId} AND "clickedAt" >= ${from} AND "clickedAt" < ${to}`;
        return row!;
    }

    async open(spike: NewClickSpike): Promise<ClickSpike | null> {
        try {
            return spikeOf(await this.prisma.clickSpike.create({ data: { ...spike, openLinkId: spike.linkId } }));
        } catch (err) {
            if (isUniqueViolation(err)) return null;
            throw err;
        }
    }

    async extend(id: string, window: { clicks: number; botClicks: number }, at: Date): Promise<void> {
        await this.prisma.$transaction([
            this.prisma.clickSpike.updateMany({ where: { id, endedAt: null }, data: { lastSeenAt: at } }),
            this.prisma.clickSpike.updateMany({
                where: { id, endedAt: null, peakClicks: { lt: window.clicks } },
                data: { peakClicks: window.clicks, peakBotClicks: window.botClicks },
            }),
        ]);
    }

    closeQuiet(before: Date): Promise<number> {
        return this.prisma.$executeRaw`
            UPDATE "ClickSpike" SET "endedAt" = "lastSeenAt", "openLinkId" = NULL
            WHERE "openLinkId" IS NOT NULL AND "lastSeenAt" < ${before}`;
    }

    async list(query: ClickSpikeQuery): Promise<Page<ClickSpikeView>> {
        const rows = await this.prisma.clickSpike.findMany({
            where: {
                workspaceId: query.workspaceId,
                linkId: query.linkId,
                link:
                    query.folderId || query.campaignId
                        ? { folderId: query.folderId, campaigns: query.campaignId ? { some: { campaignId: query.campaignId } } : undefined }
                        : undefined,
                startedAt: query.to ? { lt: query.to } : undefined,
                lastSeenAt: query.from ? { gte: query.from } : undefined,
                ...(query.status ? { reviewedAt: query.status === "open" ? null : { not: null } } : {}),
            },
            orderBy: [{ startedAt: "desc" }, { id: "desc" }],
            include: LINK,
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(spikeOf), nextCursor: page.nextCursor };
    }

    async review(id: string, workspaceId: string, userId: string | null, at: Date): Promise<ClickSpikeView | null> {
        await this.prisma.clickSpike.updateMany({
            where: { id, workspaceId, reviewedAt: null },
            data: { reviewedAt: at, reviewedByUserId: userId },
        });
        const row = await this.prisma.clickSpike.findFirst({ where: { id, workspaceId }, include: LINK });
        return row && spikeOf(row);
    }

    async settings(workspaceId: string): Promise<ClickAlertSettings> {
        return settingsOf(await this.prisma.clickAlertSettings.findUniqueOrThrow({ where: { workspaceId } }));
    }

    async saveSettings(workspaceId: string, input: ClickAlertSettings): Promise<ClickAlertSettings> {
        return settingsOf(await this.prisma.clickAlertSettings.update({ where: { workspaceId }, data: input }));
    }
}
