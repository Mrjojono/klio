import type { PrismaClient } from "@prisma/client";
import type { ISecurityPolicyRepository, StoredSecurityPolicy } from "../../domain/repositories";
import type { SecurityPolicy } from "../../domain/security/policy";

export class PrismaSecurityPolicyRepository implements ISecurityPolicyRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async find(workspaceId: string): Promise<StoredSecurityPolicy | null> {
        const row = await this.prisma.securityPolicy.findUnique({ where: { workspaceId } });
        return row ? { ...row, protectedDomains: row.protectedDomains, allowlist: row.allowlist, blocklist: row.blocklist } : null;
    }

    async save(workspaceId: string, policy: SecurityPolicy, userId: string | null): Promise<StoredSecurityPolicy> {
        const data = { ...policy, updatedByUserId: userId };
        return this.prisma.securityPolicy.upsert({ where: { workspaceId }, create: { workspaceId, ...data }, update: data });
    }
}
