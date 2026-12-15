import { enforces } from "../../domain/security/policy";
import type { SecurityPolicies } from "./SecurityPolicies";
import type { Scope } from "../../domain/entities/Account";
import type { Link } from "../../domain/entities/Link";
import { LinkStatus } from "../../domain/entities/Link";
import type { UrlScan } from "../../domain/entities/Security";
import type { ILinkRepository } from "../../domain/repositories";
import { routingUrls } from "../../domain/routing";
import type { LinkLifecycle } from "../links/LinkLifecycle";
import { resolveLink } from "../links/resolveLink";
import type { UrlAssessor } from "./UrlScanner";

const RESCAN_TIMEOUT_MS = 10_000;

export type LinkScanResult = { link: Link; scans: UrlScan[]; blocked: boolean; riskScore: number };

/** Réanalyse toutes les destinations d'un lien ; bloque le lien si l'une est dangereuse. */
export class ScanLinkUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly scanner: UrlAssessor,
        private readonly lifecycle: LinkLifecycle,
        private readonly policies: SecurityPolicies | null = null,
    ) {}

    async execute(ref: string, reason: string, scope?: Scope, now = new Date()): Promise<LinkScanResult> {
        const link = await resolveLink(this.links, ref, scope);
        const urls = [...new Set([link.targetUrl, ...routingUrls(link.routing)])];
        const scans: UrlScan[] = [];
        for (const url of urls) {
            // Cache autorisé pour la revérification périodique seulement.
            scans.push(
                await this.scanner.scan(url, {
                    trigger: "rescan",
                    timeoutMs: RESCAN_TIMEOUT_MS,
                    useCache: reason === "periodic",
                }),
            );
        }
        // Politique du workspace : listes du client ; OFF et MONITOR ne bloquent jamais.
        const policy = this.policies ? await this.policies.forLink(link) : null;
        if (policy) scans.splice(0, scans.length, ...scans.map((sc) => this.policies!.adjust(sc, policy)));
        const riskScore = Math.max(0, ...scans.map((s) => s.score));
        await this.links.markScanned(link.id, riskScore, now);

        const dangerous = scans.find((s) => s.verdict === "BLOCK");
        let blocked = link.status === LinkStatus.BLOCKED;
        if (dangerous && link.status === LinkStatus.ACTIVE && (!policy || enforces(policy.mode))) {
            blocked = await this.lifecycle.block(
                link,
                reason === "abuse_report" ? "abuse_report_confirmed" : "dangerous_destination",
                { url: dangerous.url, score: dangerous.score, scanId: dangerous.id, trigger: reason },
                now,
            );
        }
        const fresh = (await this.links.findById(link.id)) ?? link;
        return { link: fresh, scans, blocked, riskScore };
    }
}
