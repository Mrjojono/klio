import { Prisma, type PrismaClient } from "@prisma/client";
import type { ClickEvent, NewClickEvent } from "../../domain/entities/ClickEvent";
import type {
    ClickListQuery,
    ClickWithLinkCode,
    CountedClickResult,
    GeoData,
    IClickRepository,
    Page,
    PageQuery,
} from "../../domain/repositories";
import { paginate, toClick } from "./mappers";

/** Une colonne JSON se vide avec DbNull, pas avec null. */
const clickData = <T extends { geoGuesses?: GeoData["geoGuesses"] }>(data: T) => ({ ...data, geoGuesses: data.geoGuesses ?? Prisma.DbNull });

export class PrismaClickRepository implements IClickRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(click: NewClickEvent): Promise<ClickEvent> {
        return toClick(await this.prisma.clickEvent.create({ data: clickData(click) }));
    }

    async recordCounted(click: NewClickEvent, now: Date): Promise<CountedClickResult> {
        return this.prisma.$transaction(async (tx) => {
            // Vérification et incrément en une seule requête : deux clics simultanés
            // ne peuvent pas dépasser maxClicks.
            const rows = await tx.$queryRaw<{ clickCount: number; maxClicks: number | null }[]>`
                UPDATE "Link"
                SET "clickCount" = "clickCount" + 1
                WHERE "id" = ${click.linkId}
                  AND "status" = 'ACTIVE'
                  AND ("maxClicks" IS NULL OR "clickCount" < "maxClicks")
                  AND ("expiresAt" IS NULL OR "expiresAt" > ${now})
                RETURNING "clickCount", "maxClicks"`;
            const row = rows[0];
            if (!row) return { accepted: false } as const;

            await tx.clickEvent.create({ data: clickData(click) });
            return { accepted: true, clickCount: row.clickCount, maxClicks: row.maxClicks } as const;
        });
    }

    async findById(id: string): Promise<ClickEvent | null> {
        const row = await this.prisma.clickEvent.findUnique({ where: { id } });
        return row ? toClick(row) : null;
    }

    async markEnriched(id: string, geo: GeoData | null, at: Date, isBot?: boolean): Promise<boolean> {
        const { count } = await this.prisma.clickEvent.updateMany({
            where: { id, enrichedAt: null },
            data: { ...(geo ? clickData(geo) : {}), ...(isBot ? { isBot: true } : {}), enrichedAt: at },
        });
        return count === 1;
    }

    async list(linkId: string, query: ClickListQuery): Promise<Page<ClickEvent>> {
        const rows = await this.prisma.clickEvent.findMany({
            where: {
                linkId,
                isBot: query.includeBots ? undefined : false,
                clickedAt: { gte: query.from, lt: query.to },
            },
            orderBy: [{ clickedAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(toClick), nextCursor: page.nextCursor };
    }

    async findUnenriched(before: Date, limit: number): Promise<ClickEvent[]> {
        const rows = await this.prisma.clickEvent.findMany({
            where: { enrichedAt: null, clickedAt: { lt: before } },
            orderBy: { clickedAt: "asc" },
            take: limit,
        });
        return rows.map(toClick);
    }

    async findAnchorable(enrichedBefore: Date, limit: number): Promise<ClickWithLinkCode[]> {
        const rows = await this.prisma.clickEvent.findMany({
            where: { anchorId: null, enrichedAt: { not: null, lt: enrichedBefore } },
            orderBy: [{ clickedAt: "asc" }, { id: "asc" }],
            take: limit,
            include: { link: { select: { code: true } } },
        });
        return rows.map(({ link, ...row }) => ({ ...toClick(row), linkCode: link.code }));
    }

    async findAnchoredByLink(linkId: string, query: PageQuery): Promise<Page<ClickWithLinkCode>> {
        const rows = await this.prisma.clickEvent.findMany({
            where: { linkId, anchorId: { not: null } },
            orderBy: [{ clickedAt: "asc" }, { id: "asc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            include: { link: { select: { code: true } } },
        });
        const page = paginate(rows, query.limit);
        return {
            items: page.items.map(({ link, ...row }) => ({ ...toClick(row), linkCode: link.code })),
            nextCursor: page.nextCursor,
        };
    }

    async findByLinkBetween(linkId: string, { from, to }: { from: Date; to: Date }, limit: number): Promise<ClickEvent[]> {
        const rows = await this.prisma.clickEvent.findMany({
            where: { linkId, clickedAt: { gte: from, lte: to } },
            orderBy: [{ clickedAt: "asc" }, { id: "asc" }],
            take: limit,
        });
        return rows.map(toClick);
    }

    async countByLink(linkId: string): Promise<{ total: number; anchored: number }> {
        const [total, anchored] = await Promise.all([
            this.prisma.clickEvent.count({ where: { linkId } }),
            this.prisma.clickEvent.count({ where: { linkId, anchorId: { not: null } } }),
        ]);
        return { total, anchored };
    }
}
