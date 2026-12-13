import { BusinessRuleError } from "../../domain/errors";
import type { Logger } from "../../domain/services";
import type { UrlAssessor } from "../security/UrlScanner";

const LINK_SCAN_TIMEOUT_MS = 8_000;

/**
 * Vérifie les URL de destination : pas de boucle vers Klio, et analyse de sécurité.
 * BLOCK refuse le lien ; WARN l'accepte (le visiteur sera averti au clic).
 */
export class DestinationGuard {
    private readonly ownHost: string;

    constructor(
        private readonly scanner: UrlAssessor,
        publicBaseUrl: string,
        private readonly logger?: Logger,
    ) {
        this.ownHost = new URL(publicBaseUrl).host.toLowerCase();
    }

    async assertAllowed(urls: string[]): Promise<{ score: number; scannedAt: Date }> {
        for (const raw of urls) {
            const url = new URL(raw);
            if (url.protocol !== "http:" && url.protocol !== "https:") {
                throw new BusinessRuleError("INVALID_URL", `Only http(s) URLs are allowed: ${raw}`);
            }
            if (url.host.toLowerCase() === this.ownHost) {
                throw new BusinessRuleError("REDIRECT_LOOP", `Destination points back to Klio: ${raw}`);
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
