import { DEFAULT_WORKSPACE_ID, type User, type Workspace } from "../../domain/entities/Account";
import { BusinessRuleError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from "../../domain/errors";
import type { IAccountRepository } from "../../domain/repositories";
import type { IPasswordHasher } from "../../domain/services";
import type { Authenticator } from "./Authenticator";
import { safeEqual, tokenHash } from "./tokens";

export const MIN_PASSWORD_LENGTH = 10;

export type NewAccountInput = { email: string; name: string; password: string };

function checkPassword(password: string) {
    if (password.length < MIN_PASSWORD_LENGTH) {
        throw new BusinessRuleError("WEAK_PASSWORD", `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
}

/** Création de comptes, connexion, mot de passe, invitations acceptées. */
export class Accounts {
    constructor(
        private readonly repo: IAccountRepository,
        private readonly passwords: IPasswordHasher,
        private readonly auth: Authenticator,
        private readonly options: { adminApiKey: string | undefined; allowSignup: boolean },
    ) {}

    async setupRequired(): Promise<boolean> {
        return (await this.repo.countUsers()) === 0;
    }

    /**
     * Premier compte : super-admin et owner du workspace par défaut.
     * Possible seulement tant qu'aucun compte n'existe ; exige la clé admin si elle est définie.
     */
    async setup(input: NewAccountInput & { adminKey?: string }): Promise<User> {
        if (!(await this.setupRequired())) throw new ConflictError("ALREADY_SET_UP", "Accounts already exist: sign in instead");
        if (this.options.adminApiKey && !(input.adminKey && safeEqual(input.adminKey, this.options.adminApiKey))) {
            throw new UnauthorizedError("The admin API key is required to create the first account");
        }
        checkPassword(input.password);
        const user = await this.repo.createUser({
            email: input.email,
            name: input.name,
            passwordHash: await this.passwords.hash(input.password),
            superAdmin: true,
        });
        await this.repo.upsertMembership(user.id, DEFAULT_WORKSPACE_ID, "OWNER");
        this.auth.markAccountsExist();
        return user;
    }

    /** Inscription libre (ALLOW_SIGNUP) : un compte et son propre workspace. */
    async signup(input: NewAccountInput & { workspaceName: string }): Promise<{ user: User; workspace: Workspace }> {
        if (!this.options.allowSignup) throw new ForbiddenError("Sign-up is disabled on this instance: ask for an invitation");
        if (await this.setupRequired()) throw new BusinessRuleError("SETUP_REQUIRED", "Create the first account with /api/auth/setup");
        checkPassword(input.password);
        const user = await this.repo.createUser({
            email: input.email,
            name: input.name,
            passwordHash: await this.passwords.hash(input.password),
            superAdmin: false,
        });
        const workspace = await this.repo.createWorkspace(input.workspaceName, user.id);
        return { user, workspace };
    }

    async login(email: string, password: string, now = new Date()): Promise<User> {
        const user = await this.repo.findUserByEmail(email);
        // Même travail que l'on connaisse l'e-mail ou non : pas d'énumération par le temps de réponse.
        const ok = await this.passwords.verify(password, user?.passwordHash ?? "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAA");
        if (!user || !ok) throw new UnauthorizedError("Wrong e-mail or password");
        await this.repo.touchLogin(user.id, now);
        return user;
    }

    /** Ferme aussi toutes les autres sessions (sessionVersion + 1). */
    async changePassword(userId: string, current: string, next: string): Promise<User> {
        const user = await this.repo.findUserById(userId);
        if (!user || !(await this.passwords.verify(current, user.passwordHash))) {
            throw new UnauthorizedError("Current password is wrong");
        }
        checkPassword(next);
        return this.repo.updatePassword(user.id, await this.passwords.hash(next));
    }

    /**
     * Accepte une invitation. Nouveau compte : `name` et `password` le créent.
     * Compte existant : `password` doit être le sien.
     */
    async acceptInvitation(
        input: { token: string; name?: string; password: string },
        now = new Date(),
    ): Promise<{ user: User; workspaceId: string }> {
        const invitation = await this.repo.findInvitationByHash(tokenHash(input.token));
        if (!invitation || invitation.acceptedAt || invitation.expiresAt <= now) throw new NotFoundError("Invitation");

        let user = await this.repo.findUserByEmail(invitation.email);
        if (user) {
            if (!(await this.passwords.verify(input.password, user.passwordHash))) {
                throw new UnauthorizedError("Wrong password for this account");
            }
        } else {
            if (!input.name) throw new BusinessRuleError("NAME_REQUIRED", "A name is required to create the account");
            checkPassword(input.password);
            user = await this.repo.createUser({
                email: invitation.email,
                name: input.name,
                passwordHash: await this.passwords.hash(input.password),
                superAdmin: false,
            });
        }
        if (!(await this.repo.acceptInvitation(invitation.id, now))) throw new NotFoundError("Invitation");
        const existing = await this.repo.findMembership(user.id, invitation.workspaceId);
        // Une invitation n'abaisse jamais un rôle existant.
        if (!existing) await this.repo.upsertMembership(user.id, invitation.workspaceId, invitation.role);
        return { user, workspaceId: invitation.workspaceId };
    }
}
