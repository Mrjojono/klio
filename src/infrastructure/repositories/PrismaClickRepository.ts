import { PrismaClient } from "@prisma/client";
import { ClickEvent } from "../../domain/entities/ClickEvent";
import type { IClickRepository } from "../../domain/repositories/IClickRepository";

export class PrismaClickRepository implements IClickRepository {
    constructor(private prisma: PrismaClient) {}

    async create(click: ClickEvent): Promise<ClickEvent> {
        const created = await this.prisma.clickEvent.create({
            data: {
                id: click.id,
                linkId: click.linkId,
                ip: click.ip,
                country: click.country,
                city: click.city,
                userAgent: click.userAgent,
                referer: click.referer,
                clickedAt: click.clickedAt,
            },
        });

        return new ClickEvent({
            id: created.id,
            linkId: created.linkId,
            ip: created.ip,
            country: created.country,
            city: created.city,
            userAgent: created.userAgent,
            referer: created.referer,
            clickedAt: created.clickedAt,
        });
    }

    async countByLinkId(linkId: string): Promise<number> {
        return this.prisma.clickEvent.count({
            where: { linkId },
        });
    }

    async findByLinkId(linkId: string): Promise<ClickEvent[]> {
        const rows = await this.prisma.clickEvent.findMany({
            where: { linkId },
            orderBy: { clickedAt: "asc" },
        });

        return rows.map(
            (row) =>
                new ClickEvent({
                    id: row.id,
                    linkId: row.linkId,
                    ip: row.ip,
                    country: row.country,
                    city: row.city,
                    userAgent: row.userAgent,
                    referer: row.referer,
                    clickedAt: row.clickedAt,
                }),
        );
    }
}