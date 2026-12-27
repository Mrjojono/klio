import { roleAtLeast, type Principal } from "../../domain/entities/Account";
import { BusinessRuleError, ForbiddenError } from "../../domain/errors";
import type { IDetectionRulesRepository, StoredDetectionRow } from "../../domain/repositories";
import {
    EMPTY_WORKSPACE_DETECTION,
    mergeDetection,
    type DetectionRules,
    type WorkspaceDetection,
} from "../../domain/security/rules";
import type { Logger } from "../../domain/services";
import type { AuditLog } from "../audit/AuditLog";
import { describeIssues, PlatformDetectionSchema, WorkspaceDetectionSchema } from "./detectionSchemas";

/** Une modification est prise en compte par chaque processus en 30 s au plus. */
const CACHE_TTL_MS = 30_000;

type Cached<T> = { value: T; updatedAt: Date | null; at: number };

function rowToPlatform(row: StoredDetectionRow): DetectionRules {
    const parsed = PlatformDetectionSchema.safeParse({
        brands: row.brands,
        phishingWords: row.phishingWords,
        riskySuffixes: row.riskySuffixes,
        confusables: row.confusables,
        shorteners: row.shorteners,
        networks: { hosting: row.hostingNetworks, mobile: row.mobileNetworks },
        passwordWords: row.passwordWords,
        scores: row.scores,
        limits: row.limits,
    });
    if (!parsed.success) throw new Error(`Invalid platform detection rules in the database: ${describeIssues(parsed.error)}`);
    return { ...parsed.data, passwordWords: parsed.data.passwordWords ?? [] };
}

function rowToWorkspace(row: StoredDetectionRow | null): WorkspaceDetection {
    if (!row) return EMPTY_WORKSPACE_DETECTION;
    const parsed = WorkspaceDetectionSchema.safeParse({
        brands: row.brands,
        phishingWords: row.phishingWords,
        riskySuffixes: row.riskySuffixes,
        scores: row.scores,
    });
    // Ligne abîmée : on retombe sur les règles communes plutôt que de casser les clics.
    return parsed.success ? parsed.data : EMPTY_WORKSPACE_DETECTION;
}

/**
 * Règles de détection en base (ADR-010) : communes à la plateforme, plus les ajouts de
 * chaque workspace. Lues souvent (chaque analyse, chaque clic) : instantané en mémoire,
 * relu en arrière-plan toutes les 30 s pour suivre les modifications des autres processus.
 */
export class DetectionRulesService {
    private platform: Cached<DetectionRules> | null = null;
    private refreshing: Promise<unknown> | null = null;
    private readonly workspaces = new Map<string, Cached<WorkspaceDetection>>();

    constructor(
        private readonly repo: IDetectionRulesRepository,
        private readonly audit: AuditLog | null = null,
        private readonly logger?: Logger,
    ) {}

    /** Charge les règles communes. Absentes ou invalides : le démarrage s'arrête. */
    async load(): Promise<DetectionRules> {
        const row = await this.repo.platform();
        if (!row) throw new Error("Platform detection rules are missing: apply the migrations (prisma migrate deploy)");
        const value = rowToPlatform(row);
        this.platform = { value, updatedAt: row.updatedAt, at: Date.now() };
        return value;
    }

    /** Règles communes en vigueur (instantané ; relu en arrière-plan s'il a vieilli). */
    current(): DetectionRules {
        if (!this.platform) throw new Error("Detection rules not loaded");
        if (Date.now() - this.platform.at > CACHE_TTL_MS && !this.refreshing) {
            this.refreshing = this.load()
                .catch((err) => this.logger?.error({ err }, "detection rules refresh failed: keeping the previous rules"))
                .finally(() => (this.refreshing = null));
        }
        return this.platform.value;
    }

    private async workspaceEntry(workspaceId: string): Promise<Cached<WorkspaceDetection>> {
        const cached = this.workspaces.get(workspaceId);
        if (cached && Date.now() - cached.at <= CACHE_TTL_MS) return cached;
        const row = await this.repo.workspace(workspaceId);
        const entry = { value: rowToWorkspace(row), updatedAt: row?.updatedAt ?? null, at: Date.now() };
        this.workspaces.set(workspaceId, entry);
        return entry;
    }

    async forWorkspace(workspaceId: string): Promise<WorkspaceDetection> {
        return (await this.workspaceEntry(workspaceId)).value;
    }

    /** Règles effectives d'un workspace : communes + ses ajouts. */
    async effective(workspaceId: string): Promise<DetectionRules> {
        return mergeDetection(this.current(), await this.forWorkspace(workspaceId));
    }

    async view(p: Principal) {
        const platform = this.current();
        const ws = await this.workspaceEntry(p.workspaceId);
        return {
            platform: { ...platform, updatedAt: this.platform?.updatedAt ?? null },
            workspace: { ...ws.value, updatedAt: ws.updatedAt },
            canEditPlatform: p.superAdmin,
        };
    }

    async updatePlatform(p: Principal, input: unknown, now = new Date()) {
        if (!p.superAdmin) throw new ForbiddenError("Only platform administrators change the common detection rules");
        const parsed = PlatformDetectionSchema.safeParse(input);
        if (!parsed.success) throw new BusinessRuleError("INVALID_DETECTION_RULES", describeIssues(parsed.error));
        const before = this.current();
        const next = { ...parsed.data, passwordWords: parsed.data.passwordWords ?? before.passwordWords };
        await this.repo.savePlatform(next, p.userId);
        await this.load();
        await this.audit?.record(
            "detection.changed",
            { type: "platform", id: "platform", workspaceId: null },
            { scope: "platform", byUserId: p.userId, ...changeSummary(before, next) },
            now,
        );
        return this.view(p);
    }

    async updateWorkspace(p: Principal, input: unknown, now = new Date()) {
        if (!roleAtLeast(p.role, "ADMIN")) throw new ForbiddenError("Only admins change the workspace detection rules");
        const parsed = WorkspaceDetectionSchema.safeParse(input);
        if (!parsed.success) throw new BusinessRuleError("INVALID_DETECTION_RULES", describeIssues(parsed.error));
        await this.repo.saveWorkspace(p.workspaceId, parsed.data, p.userId);
        this.workspaces.delete(p.workspaceId);
        await this.audit?.record(
            "detection.changed",
            { type: "workspace", id: p.workspaceId, workspaceId: p.workspaceId },
            {
                scope: "workspace",
                byUserId: p.userId,
                byApiKeyId: p.apiKeyId,
                brands: Object.keys(parsed.data.brands).length,
                phishingWords: parsed.data.phishingWords.length,
                riskySuffixes: parsed.data.riskySuffixes.length,
                scores: parsed.data.scores,
            },
            now,
        );
        return this.view(p);
    }
}

/** Trace d'audit lisible : tailles des listes et poids modifiés. */
function changeSummary(before: DetectionRules, after: DetectionRules) {
    const scores = Object.fromEntries(
        Object.entries(after.scores).filter(([code, w]) => before.scores[code as keyof typeof before.scores] !== w),
    );
    return {
        brands: Object.keys(after.brands).length,
        phishingWords: after.phishingWords.length,
        riskySuffixes: after.riskySuffixes.length,
        shorteners: after.shorteners.length,
        passwordWords: after.passwordWords.length,
        scoresChanged: scores,
    };
}
