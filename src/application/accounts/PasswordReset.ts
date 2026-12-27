import type { User } from "../../domain/entities/Account";
import { NotFoundError } from "../../domain/errors";
import type { IAccountRepository } from "../../domain/repositories";
import type { IMailer, IPasswordHasher, Logger } from "../../domain/services";
import type { PasswordPolicy } from "./PasswordPolicy";
import { newInvitationToken, tokenHash } from "./tokens";

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

/**
 * Mot de passe oublié : un lien à usage unique envoyé à l'adresse du compte.
 * L'adresse de la console vient de la configuration, jamais de la requête.
 */
export class PasswordReset {
    constructor(
        private readonly repo: IAccountRepository,
        private readonly passwords: IPasswordHasher,
        private readonly policy: PasswordPolicy,
        private readonly mailer: IMailer | null,
        private readonly config: { from?: string; consoleUrl?: string },
        private readonly logger: Logger,
    ) {}

    get enabled(): boolean {
        return Boolean(this.mailer && this.config.from && this.config.consoleUrl);
    }

    /** Ne dit jamais si l'adresse a un compte. */
    async request(email: string, now = new Date()): Promise<void> {
        const { from, consoleUrl } = this.config;
        if (!this.mailer || !from || !consoleUrl) return;
        const user = await this.repo.findUserByEmail(email);
        if (!user) return;
        const token = newInvitationToken();
        await this.repo.createPasswordReset(user.id, tokenHash(token), new Date(now.getTime() + PASSWORD_RESET_TTL_MS));
        const link = new URL("/reset", consoleUrl);
        link.searchParams.set("token", token);
        const ignore = "If you did not ask for this, ignore this e-mail: your password does not change.";
        await this.mailer.send({
            to: user.email,
            from,
            subject: "Reset your Klio password",
            text: ["Choose a new password (link valid for 30 minutes, once):", link.href, "", ignore].join("\n"),
            html: `<p><a href="${link.href}">Choose a new password</a> (valid for 30 minutes, once).</p><p style="color:#666">${ignore}</p>`,
            headers: { "Auto-Submitted": "auto-generated" },
        });
    }

    /** Envoi en arrière-plan : la réponse ne prend pas plus de temps quand le compte existe. */
    requestInBackground(email: string): void {
        void this.request(email).catch((err) => this.logger.warn({ err }, "password reset e-mail failed"));
    }

    /** Ferme aussi toutes les sessions ouvertes (sessionVersion + 1). */
    async reset(token: string, password: string, now = new Date()): Promise<User> {
        // Vérifié avant d'utiliser le lien : un mot de passe refusé ne le consomme pas.
        const user = await this.repo.findPasswordResetUser(tokenHash(token), now);
        if (!user) throw new NotFoundError("Password reset link");
        this.policy.check(password, user);
        const userId = await this.repo.consumePasswordReset(tokenHash(token), now);
        if (!userId) throw new NotFoundError("Password reset link");
        return this.repo.updatePassword(userId, await this.passwords.hash(password));
    }
}
