import { createHmac, timingSafeEqual } from "node:crypto";
import type { UrlScan } from "../../domain/entities/Security";
import type { ISecurityEventRepository, NewSecurityEvent } from "../../domain/repositories";
import type { Logger } from "../../domain/services";
import { hostOfUrl } from "../../domain/security/urls";
import type { AuditLog } from "../audit/AuditLog";
import type { SecurityAlerts } from "./SecurityAlerts";
import type { UrlAssessor } from "./UrlScanner";

const ACK_TTL_MS = 15 * 60_000;

export type ProtectionContext = {
    source: "link" | "safelink";
    linkId: string | null;
    /** Workspace du lien ; null pour les liens protégés d'e-mail. */
    workspaceId: string | null;
    ipHash: string | null;
    userAgent: string | null;
};

/**
 * Vérification au moment du clic : une URL saine à l'envoi peut devenir malveillante
 * ensuite. Verdict en cache (SCAN_CACHE_TTL), sinon analyse rapide dans un budget borné.
 */
export class ClickProtection {
    constructor(
        private readonly scanner: UrlAssessor,
        private readonly events: ISecurityEventRepository,
        private readonly alerts: SecurityAlerts,
        private readonly ackKey: Buffer,
        private readonly options: { enabled: boolean; timeoutMs: number },
        private readonly logger: Logger,
        private readonly audit: AuditLog | null = null,
        private readonly onDecision: ((action: NewSecurityEvent["action"]) => void) | null = null,
    ) {}

    get enabled(): boolean {
        return this.options.enabled;
    }

    /** null : protection désactivée, ou analyse en échec (on laisse passer, journalisé). */
    async assess(url: string, trigger: "click" | "safelink" = "click", force = false): Promise<UrlScan | null> {
        // `force` : la politique du workspace a déjà décidé d'analyser (ADR-007).
        if (!this.options.enabled && !force) return null;
        try {
            return await this.scanner.scan(url, { trigger, timeoutMs: this.options.timeoutMs, useCache: true });
        } catch (err) {
            this.logger.error({ err, url }, "click-time scan failed, allowing");
            return null;
        }
    }

    /** Jeton « j'ai compris le risque » : lié à une portée (lien, URL), valable 15 min. */
    ackToken(scope: string, now = new Date()): string {
        const exp = now.getTime() + ACK_TTL_MS;
        return `${exp.toString(36)}.${this.sign(scope, exp)}`;
    }

    verifyAck(scope: string, token: string | undefined, now = new Date()): boolean {
        if (!token) return false;
        const [expRaw, mac] = token.split(".");
        if (!expRaw || !mac) return false;
        const exp = parseInt(expRaw, 36);
        if (!Number.isFinite(exp) || exp < now.getTime()) return false;
        const expected = Buffer.from(this.sign(scope, exp));
        const given = Buffer.from(mac);
        return expected.length === given.length && timingSafeEqual(expected, given);
    }

    private sign(scope: string, exp: number): string {
        return createHmac("sha256", this.ackKey).update(`ack|${scope}|${exp}`).digest("base64url").slice(0, 32);
    }

    async record(
        ctx: ProtectionContext,
        url: string,
        action: NewSecurityEvent["action"],
        scan: UrlScan,
    ): Promise<void> {
        this.onDecision?.(action);
        try {
            const event = await this.events.create({
                source: ctx.source,
                linkId: ctx.linkId,
                url,
                host: hostOfUrl(url) ?? "",
                action,
                score: scan.score,
                scanId: scan.id,
                ipHash: ctx.ipHash,
                userAgent: ctx.userAgent?.slice(0, 500) ?? null,
            });
            await this.audit?.record(
                "security.decision",
                { type: "security_event", id: event.id, workspaceId: ctx.workspaceId },
                { source: ctx.source, linkId: ctx.linkId, url, action, score: scan.score, scanId: scan.id },
                event.createdAt,
            );
        } catch (err) {
            this.logger.error({ err }, "security event write failed");
        }
        if (action === "BLOCKED" || action === "BYPASSED") {
            await this.alerts.emit(action === "BLOCKED" ? "threat.blocked" : "threat.bypassed", {
                source: ctx.source,
                linkId: ctx.linkId,
                url,
                score: scan.score,
                scanId: scan.id,
                reasons: reasonsOf(scan),
            });
        }
    }
}

/** Raisons lisibles, des plus graves aux moins graves. */
export function reasonsOf(scan: Pick<UrlScan, "signals">): string[] {
    return [...scan.signals]
        .sort((a, b) => Number(b.critical ?? false) - Number(a.critical ?? false) || b.score - a.score)
        .map((s) => s.detail ?? s.code);
}
