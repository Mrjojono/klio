import type { Principal } from "../../domain/entities/Account";
import type { Link } from "../../domain/entities/Link";
import type { UrlScan } from "../../domain/entities/Security";
import { ForbiddenError } from "../../domain/errors";
import type { ISecurityPolicyRepository } from "../../domain/repositories";
import { applyPolicy, normalizeDomains, type SecurityMode, type SecurityPolicy } from "../../domain/security/policy";
import type { RiskThresholds } from "../../domain/security/risk";
import { roleAtLeast } from "../../domain/entities/Account";
import type { AuditLog } from "../audit/AuditLog";
import { hasWorkspaceDetection, mergeDetection, type DetectionRules, type WorkspaceDetection } from "../../domain/security/rules";

const CACHE_TTL_MS = 30_000;
const MAX_DOMAINS = 500;

/** Règles de détection en vigueur (ADR-010) : communes, et ajouts de chaque workspace. */
export type DetectionSource = {
    current(): DetectionRules;
    forWorkspace(workspaceId: string): Promise<WorkspaceDetection>;
};

/** Politique effective : mode et listes, avec les règles de détection du workspace. */
export type EffectivePolicy = SecurityPolicy & { rules: DetectionRules; customRules: boolean };

export type PolicyView = SecurityPolicy & {
    /** Aucune politique enregistrée : le workspace suit le réglage du serveur. */
    inherited: boolean;
    serverDefault: SecurityMode;
    updatedAt: Date | null;
};

/**
 * Politiques de sécurité par workspace, surchargées par lien (ADR-007).
 * Lues à chaque clic : cache mémoire de 30 s par processus, vidé localement à la modification.
 */
export class SecurityPolicies {
    private readonly cache = new Map<string, { policy: SecurityPolicy; inherited: boolean; updatedAt: Date | null; at: number }>();

    constructor(
        private readonly repo: ISecurityPolicyRepository,
        private readonly options: { serverDefault: SecurityMode; thresholds: RiskThresholds; detection: DetectionSource },
        private readonly audit: AuditLog | null = null,
    ) {}

    async forWorkspace(workspaceId: string): Promise<PolicyView> {
        const now = Date.now();
        let entry = this.cache.get(workspaceId);
        if (!entry || now - entry.at > CACHE_TTL_MS) {
            const stored = await this.repo.find(workspaceId);
            const policy: SecurityPolicy = stored
                ? { mode: stored.mode, protectedDomains: stored.protectedDomains, allowlist: stored.allowlist, blocklist: stored.blocklist }
                : { mode: this.options.serverDefault, protectedDomains: [], allowlist: [], blocklist: [] };
            entry = { policy, inherited: !stored, updatedAt: stored?.updatedAt ?? null, at: now };
            this.cache.set(workspaceId, entry);
        }
        return { ...entry.policy, inherited: entry.inherited, serverDefault: this.options.serverDefault, updatedAt: entry.updatedAt };
    }

    /** Politique effective d'un lien : celle du workspace, avec le mode du lien s'il en a un. */
    async forLink(link: Pick<Link, "workspaceId" | "securityMode">): Promise<EffectivePolicy> {
        return this.effective(link.workspaceId, link.securityMode ?? undefined);
    }

    /** Politique effective d'un workspace ; `mode` remplace le sien (surcharge d'un lien). */
    async effective(workspaceId: string, mode?: SecurityMode): Promise<EffectivePolicy> {
        const view = await this.forWorkspace(workspaceId);
        const ws = await this.options.detection.forWorkspace(workspaceId);
        return {
            mode: mode ?? view.mode,
            protectedDomains: view.protectedDomains,
            allowlist: view.allowlist,
            blocklist: view.blocklist,
            rules: mergeDetection(this.options.detection.current(), ws),
            customRules: hasWorkspaceDetection(ws),
        };
    }

    /** Verdict de l'analyse partagée, revu avec les listes et le mode du workspace. */
    adjust(scan: UrlScan, policy: EffectivePolicy): UrlScan {
        const outcome = applyPolicy(scan, policy, this.options.thresholds, policy.rules, { recheckBrands: policy.customRules });
        return { ...scan, verdict: outcome.verdict, score: outcome.score, signals: outcome.signals };
    }

    async update(p: Principal, input: SecurityPolicy, now = new Date()): Promise<PolicyView> {
        if (!roleAtLeast(p.role, "ADMIN")) throw new ForbiddenError("Only admins change the security policy");
        const policy: SecurityPolicy = {
            mode: input.mode,
            protectedDomains: normalizeDomains(input.protectedDomains).slice(0, MAX_DOMAINS),
            allowlist: normalizeDomains(input.allowlist).slice(0, MAX_DOMAINS),
            blocklist: normalizeDomains(input.blocklist).slice(0, MAX_DOMAINS),
        };
        const before = await this.forWorkspace(p.workspaceId);
        await this.repo.save(p.workspaceId, policy, p.userId);
        this.cache.delete(p.workspaceId);
        // Trace opposable : qui a baissé ou relevé la protection, et quand.
        await this.audit?.record(
            "policy.changed",
            { type: "workspace", id: p.workspaceId, workspaceId: p.workspaceId },
            {
                from: before.mode,
                to: policy.mode,
                byUserId: p.userId,
                byApiKeyId: p.apiKeyId,
                protectedDomains: policy.protectedDomains.length,
                allowlist: policy.allowlist.length,
                blocklist: policy.blocklist.length,
            },
            now,
        );
        return this.forWorkspace(p.workspaceId);
    }
}
