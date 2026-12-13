import type { UrlScan } from "../../domain/entities/Security";
import { hostMatches } from "../../domain/security/urls";
import type { IScanRepository } from "../../domain/repositories";
import type { IMailer, Logger } from "../../domain/services";
import { addressOf, collectTextParts, topHeader } from "../../shared/mime";
import type { CampaignTracker } from "../campaigns/Campaigns";
import { reasonsOf } from "../security/ClickProtection";
import type { SafeLinks } from "../security/SafeLinks";
import type { UrlAssessor } from "../security/UrlScanner";
import { extractUrls } from "./links";

const MAX_URLS = 10;
const MAX_SCREENSHOTS = 3;
const CHECK_TIMEOUT_MS = 15_000;

const VERDICT_LABEL = { ALLOW: "AUCUN RISQUE DÉTECTÉ", WARN: "SUSPECT", BLOCK: "DANGEREUX" } as const;

export type CheckMailResult = {
    sender: string | null;
    scans: UrlScan[];
    reportedSimulations: number;
    replied: boolean;
};

/**
 * Vérificateur par e-mail : un employé transfère un message suspect à verif@…,
 * Klio analyse chaque lien et répond avec le verdict, la destination finale et des captures.
 */
export class CheckMailUseCase {
    constructor(
        private readonly scanner: UrlAssessor,
        private readonly safeLinks: SafeLinks,
        private readonly campaigns: CampaignTracker,
        private readonly scans: IScanRepository,
        private readonly mailer: IMailer | null,
        private readonly config: { from: string | null; allowedDomains: string[]; ownOrigin: string },
        private readonly logger: Logger,
    ) {}

    async execute(raw: Uint8Array): Promise<CheckMailResult> {
        const sender = addressOf(topHeader(raw, "reply-to") ?? topHeader(raw, "from"));
        const subject = topHeader(raw, "subject") ?? "(sans objet)";
        const messageId = topHeader(raw, "message-id");

        const found = new Set<string>();
        for (const part of collectTextParts(raw)) {
            for (const url of extractUrls(part.type, part.text)) found.add(url);
        }

        // Liens d'exercice de phishing : signaler l'e-mail compte comme le bon réflexe.
        let reportedSimulations = 0;
        const urls: string[] = [];
        for (const url of found) {
            const token = this.campaignToken(url);
            if (token) {
                if (await this.campaigns.report(token)) reportedSimulations++;
                continue;
            }
            const original = this.safeLinks.unwrapUrl(url) ?? url;
            if (!original.startsWith(this.config.ownOrigin)) urls.push(original);
        }

        const scans: UrlScan[] = [];
        for (const [i, url] of [...new Set(urls)].slice(0, MAX_URLS).entries()) {
            scans.push(
                await this.scanner.scan(url, {
                    trigger: "mail",
                    timeoutMs: CHECK_TIMEOUT_MS,
                    useCache: false,
                    resolveRedirects: "always",
                    screenshot: i < MAX_SCREENSHOTS,
                }),
            );
        }

        // Pas de réponse aux réponses automatiques ni à soi-même (boucles de messagerie).
        const autoSubmitted = (topHeader(raw, "auto-submitted") ?? "no").toLowerCase() !== "no";
        const fromSelf = sender != null && sender === addressOf(this.config.from);
        const replied =
            autoSubmitted || fromSelf
                ? false
                : await this.reply(sender, subject, messageId, scans, reportedSimulations, urls.length);
        return { sender, scans, reportedSimulations, replied };
    }

    private campaignToken(url: string): string | null {
        if (!url.startsWith(`${this.config.ownOrigin}/p/`)) return null;
        return url.slice(this.config.ownOrigin.length + 3).split(/[/?#]/)[0] || null;
    }

    private async reply(
        sender: string | null,
        subject: string,
        messageId: string | null,
        scans: UrlScan[],
        simulations: number,
        totalUrls: number,
    ): Promise<boolean> {
        if (!this.mailer || !this.config.from || !sender) return false;
        const domain = sender.split("@")[1] ?? "";
        if (!this.config.allowedDomains.some((d) => hostMatches(domain, d))) {
            this.logger.warn({ domain }, "mail check: sender domain not allowed, no reply");
            return false;
        }

        const lines: string[] = [];
        if (simulations > 0) {
            lines.push("Bien vu : ce message était un exercice de sensibilisation au phishing. Votre signalement est enregistré.", "");
        }
        if (scans.length === 0 && simulations === 0) {
            lines.push("Aucun lien trouvé dans le message transféré.");
        }
        for (const [i, scan] of scans.entries()) {
            lines.push(`${i + 1}. ${scan.url}`, `   Verdict : ${VERDICT_LABEL[scan.verdict]} (score ${scan.score}/100)`);
            if (scan.finalUrl && scan.finalUrl !== scan.url) lines.push(`   Destination finale : ${scan.finalUrl}`);
            for (const reason of reasonsOf(scan).slice(0, 5)) lines.push(`   - ${reason}`);
            if (scan.incomplete.length) lines.push(`   (vérifications non terminées : ${scan.incomplete.join(", ")})`);
            lines.push("");
        }
        if (totalUrls > scans.length) lines.push(`${totalUrls - scans.length} lien(s) supplémentaire(s) non analysé(s).`, "");
        if (scans.some((s) => s.verdict !== "ALLOW")) {
            lines.push("Ne cliquez pas et ne saisissez aucun identifiant. Supprimez le message ou contactez l'équipe sécurité.");
        }
        lines.push("", "— Klio, vérification automatique des liens");

        const attachments = [];
        for (const [i, scan] of scans.entries()) {
            if (!scan.hasScreenshot) continue;
            const png = await this.scans.findScreenshot(scan.id);
            if (png) attachments.push({ filename: `lien-${i + 1}.png`, content: png, contentType: "image/png" });
        }

        await this.mailer.send({
            to: sender,
            from: this.config.from,
            subject: `Analyse Klio : ${subject}`.slice(0, 250),
            text: lines.join("\n"),
            inReplyTo: messageId ?? undefined,
            headers: { "Auto-Submitted": "auto-replied" },
            attachments,
        });
        return true;
    }
}
