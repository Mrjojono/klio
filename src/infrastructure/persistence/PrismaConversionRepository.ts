import { Prisma, type PrismaClient } from "@prisma/client";
import type { Conversion, ConversionType } from "../../domain/entities/Conversion";
import type { IConversionRepository, NewConversion, Page, PageQuery } from "../../domain/repositories";
import { paginate, toConversion } from "./mappers";

export class PrismaConversionRepository implements IConversionRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(conversion: NewConversion): Promise<{ conversion: Conversion; created: boolean }> {
        try {
            const row = await this.prisma.conversion.create({
                data: {
                    ...conversion,
                    metadata: (conversion.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
                },
            });
            return { conversion: toConversion(row), created: true };
        } catch (err) {
            const duplicate =
                err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
            if (!duplicate || !conversion.externalId) throw err;
            const existing = await this.prisma.conversion.findUniqueOrThrow({
                where: {
                    linkId_externalId: { linkId: conversion.linkId, externalId: conversion.externalId },
                },
            });
            return { conversion: toConversion(existing), created: false };
        }
    }

    async list(linkId: string, query: PageQuery & { type?: ConversionType }): Promise<Page<Conversion>> {
        const rows = await this.prisma.conversion.findMany({
            where: { linkId, type: query.type },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(toConversion), nextCursor: page.nextCursor };
    }
}
