import type { IClickRepository, ILinkRepository } from "../../domain/repositories";
import type { IJobQueue, Logger } from "../../domain/services";
import type { LinkLifecycle } from "../links/LinkLifecycle";

const BATCH = 500;
const STALE_CLICK_MS = 2 * 60_000;
const RESCAN_BATCH = 50;
const DOMAIN_RECHECK_MS = 24 * 3_600_000;

/**
 * Tâche périodique : expire les liens arrivés à échéance (webhook `link.expired`)
 * et relance le traitement des clics restés non enrichis (file indisponible, crash…).
 */
export class RunMaintenanceUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly clicks: IClickRepository,
        private readonly lifecycle: LinkLifecycle,
        private readonly jobs: IJobQueue,
        private readonly logger: Logger,
        private readonly rescanIntervalMs: number | null = null,
        private readonly domains: { recheckDue(now: Date, intervalMs: number): Promise<number> } | null = null,
    ) {}

    async execute(now = new Date()): Promise<{ expired: number; requeued: number; rescans: number; domains: number }> {
        const expiredLinks = await this.links.findExpiredActive(now, BATCH);
        for (const link of expiredLinks) {
            await this.lifecycle.expire(link).catch((err) =>
                this.logger.error({ err, linkId: link.id }, "expire failed"),
            );
        }

        const stale = await this.clicks.findUnenriched(new Date(now.getTime() - STALE_CLICK_MS), BATCH);
        for (const click of stale) {
            await this.jobs.enqueue("click.process", { clickId: click.id, ip: click.ip });
        }

        // Revérification périodique des destinations : un site sain peut être compromis.
        let rescans = 0;
        if (this.rescanIntervalMs != null) {
            const due = await this.links.findDueForRescan(new Date(now.getTime() - this.rescanIntervalMs), RESCAN_BATCH);
            for (const link of due) {
                await this.jobs.enqueue("link.scan", { linkId: link.id, reason: "periodic" });
            }
            rescans = due.length;
        }

        // Domaines personnalisés revérifiés chaque jour (ADR-008) : un TXT retiré coupe le domaine.
        const domains = await (this.domains?.recheckDue(now, DOMAIN_RECHECK_MS) ?? Promise.resolve(0)).catch((err) => {
            this.logger.error({ err }, "domain recheck failed");
            return 0;
        });

        return { expired: expiredLinks.length, requeued: stale.length, rescans, domains };
    }
}
