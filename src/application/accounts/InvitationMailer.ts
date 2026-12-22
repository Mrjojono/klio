import type { Invitation } from "../../domain/entities/Account";
import type { IMailer, Logger } from "../../domain/services";
import { escapeHtmlText } from "../../shared/html";

/**
 * E-mail d'invitation. L'adresse de la console vient de la configuration, jamais de la requête :
 * sinon un appelant choisirait le site où mène un e-mail signé Klio.
 */
export class InvitationMailer {
    constructor(
        private readonly mailer: IMailer | null,
        private readonly config: { from?: string; consoleUrl?: string },
        private readonly logger: Logger,
    ) {}

    /** Faux si l'envoi n'est pas configuré ou échoue : le lien reste à transmettre à la main. */
    async send(invitation: Invitation, token: string, workspaceName: string): Promise<boolean> {
        const { from, consoleUrl } = this.config;
        if (!this.mailer || !from || !consoleUrl) return false;
        const link = new URL("/invite", consoleUrl);
        link.searchParams.set("token", token);
        // Nom choisi par un utilisateur : une seule ligne, longueur bornée.
        const name = workspaceName.replace(/\s+/g, " ").trim().slice(0, 80);
        const role = invitation.role.toLowerCase();
        const expires = invitation.expiresAt.toISOString().slice(0, 10);
        const ignore = "If you did not expect this invitation, ignore this e-mail: nothing happens without you.";
        try {
            await this.mailer.send({
                to: invitation.email,
                from,
                subject: `Join ${name} on Klio`,
                text: [`You are invited to join the workspace "${name}" on Klio as ${role}.`, "", `Accept the invitation (until ${expires}):`, link.href, "", ignore].join("\n"),
                html: `<p>You are invited to join the workspace <strong>${escapeHtmlText(name)}</strong> on Klio as ${role}.</p>
<p><a href="${escapeHtmlText(link.href)}">Accept the invitation</a> (until ${expires})</p>
<p style="color:#666">${ignore}</p>`,
                headers: { "Auto-Submitted": "auto-generated" },
            });
            return true;
        } catch (err) {
            this.logger.warn({ err, invitationId: invitation.id }, "invitation e-mail failed");
            return false;
        }
    }
}
