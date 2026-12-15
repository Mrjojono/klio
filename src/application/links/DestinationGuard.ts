import { BusinessRuleError } from "../../domain/errors";
import { matchesDomain } from "../../domain/security/policy";
import type { Logger } from "../../domain/services";
import type { UrlAssessor } from "../security/UrlScanner";

const LINK_SCAN_TIMEOUT_MS = 8_000;

/** Liste noire de domaines d'un workspace (ADR-007). */
export type WorkspaceBlocklist = (workspaceId: string) => Promise<string[]>;

/**
 * Vérifie les URL de destination : pas de boucle vers Klio, liste noire du workspace, et
 * analyse de sécurité. BLOCK refuse le lien ; WARN l'accepte (le visiteur sera averti au clic).
 */
export class DestinationGuard {
    private readonly ownHost: string;

    constructor(
        private readonly scanner: UrlAssessor,
        publicBaseUrl: string,
        private readonly logger?: Logger,
        private readonly blocklistOf?: WorkspaceBlocklist,
    ) {
        this.ownHost = new URL(publicBaseUrl).host.toLowerCase();
    }

    async assertAllowed(urls: string[], workspaceId?: string): Promise<{ score: number; scannedAt: Date }> {
        for (const raw of urls) {
            const url = new URL(raw);
            if (url.protocol !== "http:" && url.protocol !== "https:") {
                throw new BusinessRuleError("INVALID_URL", `Only http(s) URLs are allowed: ${raw}`);
            }
            if (url.host.toLowerCase() === this.ownHost) {
                throw new BusinessRuleError("REDIRECT_LOOP", `Destination points back to Klio: ${raw}`);
            }
        }

        // Liste noire du workspace : refus dès la création, sans attendre le premier clic.
        const blocklist = workspaceId && this.blocklistOf ? await this.blocklistOf(workspaceId) : [];
        for (const raw of urls) {
            const host = new URL(raw).hostname.toLowerCase();
            const domain = blocklist.find((d) => matchesDomain(host, d));
            if (domain) {
                throw new BusinessRuleError("BLOCKED_DOMAIN", `${host} is on this workspace's blocklist`, { url: raw, domain });
            }
        }

        let score = 0;
        for (const url of [...new Set(urls)]) {
            const scan = await this.scanner.scan(url, { trigger: "link", timeoutMs: LINK_SCAN_TIMEOUT_MS, useCache: true });
            score = Math.max(score, scan.score);
            if (scan.verdict === "BLOCK") {
                throw new BusinessRuleError("UNSAFE_URL", "Destination flagged as unsafe", {
                    url,
                    scanId: scan.id,
                    score: scan.score,
                    signals: scan.signals,
                });
            }
            if (scan.verdict === "WARN") {
                this.logger?.warn({ url, score: scan.score, scanId: scan.id }, "risky destination accepted (visitors will be warned)");
            }
        }
        return { score, scannedAt: new Date() };
    }
}
