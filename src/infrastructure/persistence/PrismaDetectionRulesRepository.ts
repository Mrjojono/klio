import type { Prisma, PrismaClient } from "@prisma/client";
import type { IDetectionRulesRepository, StoredDetectionRow } from "../../domain/repositories";
import type { DetectionRules, WorkspaceDetection } from "../../domain/security/rules";

/** Identifiant de la ligne des règles communes (posée par la migration). */
const PLATFORM_ID = "platform";

export class PrismaDetectionRulesRepository implements IDetectionRulesRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async platform(): Promise<StoredDetectionRow | null> {
        return this.prisma.detectionRules.findFirst({ where: { workspaceId: null } });
    }

    async workspace(workspaceId: string): Promise<StoredDetectionRow | null> {
        return this.prisma.detectionRules.findUnique({ where: { workspaceId } });
    }

    async savePlatform(rules: DetectionRules, userId: string | null): Promise<void> {
        const data = {
            brands: rules.brands as Prisma.InputJsonObject,
            phishingWords: rules.phishingWords,
            riskySuffixes: rules.riskySuffixes,
            shorteners: rules.shorteners,
            hostingNetworks: rules.networks.hosting,
            mobileNetworks: rules.networks.mobile,
            passwordWords: rules.passwordWords,
            confusables: rules.confusables as Prisma.InputJsonObject,
            scores: rules.scores as Prisma.InputJsonObject,
            limits: rules.limits as Prisma.InputJsonObject,
            updatedByUserId: userId,
        };
        const existing = await this.prisma.detectionRules.findFirst({ where: { workspaceId: null }, select: { id: true } });
        if (existing) await this.prisma.detectionRules.update({ where: { id: existing.id }, data });
        else await this.prisma.detectionRules.create({ data: { id: PLATFORM_ID, ...data } });
    }

    async saveWorkspace(workspaceId: string, rules: WorkspaceDetection, userId: string | null): Promise<void> {
        const data = {
            brands: rules.brands as Prisma.InputJsonObject,
            phishingWords: rules.phishingWords,
            riskySuffixes: rules.riskySuffixes,
            scores: rules.scores as Prisma.InputJsonObject,
            updatedByUserId: userId,
        };
        await this.prisma.detectionRules.upsert({ where: { workspaceId }, create: { workspaceId, ...data }, update: data });
    }
}
