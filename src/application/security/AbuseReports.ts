import type { Scope } from "../../domain/entities/Account";
import type { AbuseReason, AbuseReport } from "../../domain/entities/Security";
import { LinkStatus } from "../../domain/entities/Link";
import { BusinessRuleError, NotFoundError } from "../../domain/errors";
import type { IAbuseReportRepository, ILinkRepository } from "../../domain/repositories";
import type { IJobQueue, Logger } from "../../domain/services";
import type { AuditLog } from "../audit/AuditLog";
import type { LinkLifecycle } from "../links/LinkLifecycle";
import type { SecurityAlerts } from "./SecurityAlerts";

export type AbuseReportInput = {
    code: string;
    reason: AbuseReason;
    details?: string;
    contact?: string;
    ipHash: string;
};

/**
 * Signalement d'abus par n'importe quel visiteur. Chaque signalement relance une analyse ;
 * au-delà de ABUSE_REPORT_THRESHOLD signalants distincts, le lien est bloqué en attendant revue.
 */
export class ReportAbuseUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly reports: IAbuseReportRepository,
        private readonly lifecycle: LinkLifecycle,
        private readonly jobs: IJobQueue,
        private readonly alerts: SecurityAlerts,
        private readonly threshold: number,
        private readonly logger: Logger,
        private readonly audit: AuditLog | null = null,
    ) {}

    async execute(input: AbuseReportInput): Promise<{ report: AbuseReport; created: boolean; blocked: boolean }> {
        const link = await this.links.findByCode(input.code);
        if (!link) throw new NotFoundError("Link");

        const { report, created } = await this.reports.create({
            linkId: link.id,
            reason: input.reason,
            details: input.details?.slice(0, 2_000) ?? null,
            contact: input.contact?.slice(0, 200) ?? null,
            ipHash: input.ipHash,
        });
        if (!created) return { report, created, blocked: link.status === LinkStatus.BLOCKED };

        await this.jobs
            .enqueue("link.scan", { linkId: link.id, reason: "abuse_report" })
            .catch((err) => this.logger.error({ err, linkId: link.id }, "link.scan enqueue failed"));

        const open = await this.reports.countOpen(link.id);
        // Ni détails ni contact dans le journal : ils peuvent contenir des données personnelles.
        await this.audit?.record("abuse.reported", { type: "abuse_report", id: report.id, workspaceId: link.workspaceId }, {
            linkId: link.id,
            code: link.code,
            reason: input.reason,
            openReports: open,
        });
        await this.alerts.emit("abuse.reported", {
            linkId: link.id,
            code: link.code,
            targetUrl: link.targetUrl,
            reason: input.reason,
            openReports: open,
        });

        let blocked = false;
        if (open >= this.threshold && link.status === LinkStatus.ACTIVE) {
            blocked = await this.lifecycle.block(link, "abuse_reports", { openReports: open });
        }
        return { report, created, blocked };
    }
}

export type AbuseResolution = "dismiss" | "block";

export class ResolveAbuseReportUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly reports: IAbuseReportRepository,
        private readonly lifecycle: LinkLifecycle,
        private readonly audit: AuditLog | null = null,
    ) {}

    async execute(id: string, action: AbuseResolution, note?: string, scope?: Scope, now = new Date()): Promise<{ resolved: number }> {
        const report = await this.reports.findById(id);
        if (!report) throw new NotFoundError("AbuseReport");
        const link = await this.links.findById(report.linkId);
        if (!link || (scope && link.workspaceId !== scope.workspaceId)) throw new NotFoundError("AbuseReport");
        if (report.status !== "OPEN") {
            throw new BusinessRuleError("REPORT_ALREADY_RESOLVED", `Report already ${report.status.toLowerCase()}`);
        }

        let resolved = 1;
        if (action === "dismiss") {
            await this.reports.resolve(id, "DISMISSED", note ?? "dismissed", now);
        } else {
            await this.lifecycle.block(link, "abuse_confirmed", { reportId: id }, now);
            resolved = await this.reports.resolveOpenForLink(link.id, "ACTIONED", note ?? "link blocked", now);
        }
        await this.audit?.record("abuse.resolved", { type: "abuse_report", id, workspaceId: link.workspaceId }, { linkId: link.id, action, resolved }, now);
        return { resolved };
    }
}
