import { Prisma, type PrismaClient } from "@prisma/client";
import type { CustomDomain } from "../../domain/entities/Domain";
import { ConflictError } from "../../domain/errors";
import type { ICustomDomainRepository, NewCustomDomain } from "../../domain/repositories";

export class PrismaCustomDomainRepository implements ICustomDomainRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(domain: NewCustomDomain): Promise<CustomDomain> {
        try {
            return await this.prisma.domain.create({ data: domain });
        } catch (err) {
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
                throw new ConflictError("DOMAIN_TAKEN", "This domain is already registered");
            }
            throw err;
        }
    }

    findById(id: string) {
        return this.prisma.domain.findUnique({ where: { id } });
    }

    findByHostname(hostname: string) {
        return this.prisma.domain.findUnique({ where: { hostname } });
    }

    listByWorkspace(workspaceId: string) {
        return this.prisma.domain.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } });
    }

    listVerified() {
        return this.prisma.domain.findMany({
            where: { verifiedAt: { not: null } },
            select: { hostname: true, workspaceId: true, rootRedirectUrl: true },
        });
    }

    findDueForCheck(before: Date, limit: number) {
        return this.prisma.domain.findMany({
            where: { OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: before } }] },
            orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } },
            take: limit,
        });
    }

    recordCheck(id: string, result: { verifiedAt: Date | null; lastError: string | null; checkedAt: Date }) {
        return this.prisma.domain.update({
            where: { id },
            data: { verifiedAt: result.verifiedAt, lastError: result.lastError, lastCheckedAt: result.checkedAt },
        });
    }

    recordHosting(id: string, state: { hostingStatus: string | null; hostingError: string | null }) {
        return this.prisma.domain.update({ where: { id }, data: state });
    }

    update(id: string, patch: { rootRedirectUrl?: string | null }) {
        return this.prisma.domain.update({ where: { id }, data: patch });
    }

    async delete(id: string): Promise<void> {
        await this.prisma.domain.delete({ where: { id } });
    }

    countLinks(hostname: string) {
        return this.prisma.link.count({ where: { domainHost: hostname } });
    }
}
