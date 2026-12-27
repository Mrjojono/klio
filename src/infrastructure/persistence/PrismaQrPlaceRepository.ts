import type { Prisma, PrismaClient } from "@prisma/client";
import type { QrPlace, QrPlaceInput, QrPlaceWithCounts, SourceAccuracy } from "../../domain/entities/QrPlace";
import { ConflictError } from "../../domain/errors";
import { SAME_CITY_KM } from "../../domain/geo";
import type { IQrPlaceRepository, Page, PageQuery } from "../../domain/repositories";
import { isUniqueViolation, paginate } from "./mappers";

export class PrismaQrPlaceRepository implements IQrPlaceRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async list(query: PageQuery & { workspaceId: string; search?: string; ids?: string[] }): Promise<Page<QrPlaceWithCounts>> {
        const rows = await this.prisma.qrPlace.findMany({
            where: { workspaceId: query.workspaceId, id: query.ids ? { in: query.ids } : undefined, name: query.search ? { contains: query.search, mode: "insensitive" } : undefined },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        const totals = await this.prisma.link.groupBy({
            by: ["qrPlaceId"],
            where: { qrPlaceId: { in: page.items.map((p) => p.id) } },
            _count: { _all: true },
            _sum: { clickCount: true },
        });
        const of = new Map(totals.map((t) => [t.qrPlaceId, t]));
        return { items: page.items.map((p) => ({ ...p, linkCount: of.get(p.id)?._count._all ?? 0, clicks: of.get(p.id)?._sum.clickCount ?? 0 })), nextCursor: page.nextCursor };
    }

    findById(id: string): Promise<QrPlace | null> {
        return this.prisma.qrPlace.findUnique({ where: { id } });
    }

    create(workspaceId: string, input: QrPlaceInput): Promise<QrPlace> {
        return this.unique(input.name, () => this.prisma.qrPlace.create({ data: { workspaceId, ...input } }));
    }

    update(id: string, input: Partial<QrPlaceInput>): Promise<QrPlace> {
        return this.unique(input.name, () => this.prisma.qrPlace.update({ where: { id }, data: input }));
    }

    async delete(id: string): Promise<void> {
        await this.prisma.qrPlace.delete({ where: { id } });
    }

    async accuracy(workspaceId: string, { from, to }: { from: Date; to: Date }): Promise<SourceAccuracy[]> {
        const rows = await this.prisma.$queryRaw<SourceAccuracy[]>`
            WITH gaps AS (
                SELECT g.source, COALESCE(c."network", 'unknown') AS network,
                       2 * 6371 * asin(LEAST(1, sqrt(
                           sin(radians(g.lat - p."latitude") / 2) ^ 2
                           + cos(radians(p."latitude")) * cos(radians(g.lat)) * sin(radians(g.lng - p."longitude") / 2) ^ 2
                       ))) AS km
                FROM "QrPlace" p
                JOIN "Link" l ON l."qrPlaceId" = p."id"
                JOIN "ClickEvent" c ON c."linkId" = l."id"
                CROSS JOIN LATERAL (
                    SELECT key AS source, (value->>0)::float8 AS lat, (value->>1)::float8 AS lng
                    FROM jsonb_each(CASE WHEN jsonb_typeof(c."geoGuesses") = 'object' THEN c."geoGuesses" ELSE '{}'::jsonb END)
                    UNION ALL
                    SELECT 'combined', c."latitude", c."longitude" WHERE c."latitude" IS NOT NULL AND c."longitude" IS NOT NULL
                ) g
                WHERE p."workspaceId" = ${workspaceId} AND NOT c."isBot" AND c."clickedAt" >= ${from} AND c."clickedAt" < ${to}
            )
            SELECT source, COALESCE(network, 'all') AS network, COUNT(*)::int AS clicks,
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY km) AS "medianKm",
                   percentile_cont(0.9) WITHIN GROUP (ORDER BY km) AS "p90Km",
                   AVG(CASE WHEN km <= ${SAME_CITY_KM} THEN 1 ELSE 0 END)::float8 AS "within50Km"
            FROM gaps GROUP BY GROUPING SETS ((source), (source, network))
            ORDER BY (network IS NOT NULL), "medianKm", source`;
        return rows;
    }

    private async unique<T>(name: string | undefined, run: () => Prisma.PrismaPromise<T>): Promise<T> {
        try {
            return await run();
        } catch (err) {
            if (isUniqueViolation(err)) throw new ConflictError("PLACE_NAME_TAKEN", `A place named "${name}" already exists`);
            throw err;
        }
    }
}
