import {
    DEFAULT_WORKSPACE_ID,
    type ApiKey,
    type Principal,
    type User,
    type WorkspaceRole,
} from "../../domain/entities/Account";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "../../domain/errors";
import type { IAccountRepository } from "../../domain/repositories";
import { API_KEY_PREFIX, SESSION_TTL_MS, safeEqual, tokenHash, type SessionTokens } from "./tokens";

/** Qui appelle, avant le choix du workspace. */
export type Identity =
    | { kind: "user"; user: User; superAdmin: boolean }
    | { kind: "apiKey"; apiKey: ApiKey; superAdmin: false }
    /** ADMIN_API_KEY, ou mode ouvert (aucune clé admin, aucun compte). */
    | { kind: "admin" | "open"; superAdmin: true };

export type Credentials = {
    /** Bearer, x-api-key ou ?api_key. */
    token: string | null;
    session: string | null;
};

const TOUCH_EVERY_MS = 60_000;

/**
 * Transforme des identifiants en identité, puis en `Principal` sur un workspace.
 * C'est la frontière d'isolation : tout ce qui suit ne voit qu'un workspace.
 */
export class Authenticator {
    /** Mis en cache dès qu'un compte existe : on ne revient jamais au mode ouvert. */
    private accountsExist = false;

    constructor(
        private readonly accounts: IAccountRepository,
        private readonly sessions: SessionTokens,
        private readonly adminApiKey: string | undefined,
    ) {}

    /** Mode ouvert : pas de clé admin et aucun compte. */
    async isOpen(): Promise<boolean> {
        if (this.adminApiKey || this.accountsExist) return false;
        this.accountsExist = (await this.accounts.countUsers()) > 0;
        return !this.accountsExist;
    }

    /** À appeler après la création du premier compte. */
    markAccountsExist() {
        this.accountsExist = true;
    }

    /** Lève UnauthorizedError si les identifiants sont absents ou invalides. */
    async identify(creds: Credentials, now = new Date()): Promise<Identity> {
        if (creds.token) return this.fromToken(creds.token, now);
        if (creds.session) {
            const identity = await this.fromSession(creds.session);
            if (identity) return identity;
        }
        if (await this.isOpen()) return { kind: "open", superAdmin: true };
        throw new UnauthorizedError();
    }

    /** Déconnexion : le jeton ne sert plus, même conservé ailleurs. */
    async closeSession(token: string): Promise<void> {
        if (!this.sessions.verify(token)) return;
        await this.accounts.revokeSession(tokenHash(token), new Date(Date.now() + SESSION_TTL_MS));
    }

    /** Comme identify, mais null au lieu d'une erreur (statut de session). */
    async tryIdentify(creds: Credentials): Promise<Identity | null> {
        try {
            return await this.identify(creds);
        } catch (err) {
            if (err instanceof UnauthorizedError) return null;
            throw err;
        }
    }

    /**
     * Choisit le workspace de la requête : celui demandé (id ou slug), sinon le premier du membre.
     * Un workspace inconnu ou dont on n'est pas membre donne 404 : on ne révèle pas son existence.
     */
    async principal(identity: Identity, requested: string | null): Promise<Principal> {
        switch (identity.kind) {
            case "apiKey": {
                const { apiKey } = identity;
                if (requested && requested !== apiKey.workspaceId) {
                    const ws = await this.accounts.findWorkspace(requested);
                    if (ws?.id !== apiKey.workspaceId) throw new ForbiddenError("This API key belongs to another workspace");
                }
                return this.make(identity, apiKey.workspaceId, apiKey.role, { apiKeyId: apiKey.id });
            }
            case "admin":
            case "open": {
                const ws = requested ? await this.accounts.findWorkspace(requested) : null;
                if (requested && !ws) throw new NotFoundError("Workspace");
                return this.make(identity, ws?.id ?? DEFAULT_WORKSPACE_ID, "OWNER");
            }
            case "user": {
                const { user } = identity;
                if (requested) {
                    const ws = await this.accounts.findWorkspace(requested);
                    if (!ws) throw new NotFoundError("Workspace");
                    const membership = await this.accounts.findMembership(user.id, ws.id);
                    if (membership) return this.make(identity, ws.id, membership.role, { userId: user.id });
                    if (user.superAdmin) return this.make(identity, ws.id, "OWNER", { userId: user.id });
                    throw new NotFoundError("Workspace");
                }
                const [first] = await this.accounts.workspacesOf(user.id);
                if (first) return this.make(identity, first.id, first.role, { userId: user.id });
                if (user.superAdmin) return this.make(identity, DEFAULT_WORKSPACE_ID, "OWNER", { userId: user.id });
                throw new ForbiddenError("You are not a member of any workspace");
            }
        }
    }

    private make(
        identity: Identity,
        workspaceId: string,
        role: WorkspaceRole,
        ids: { userId?: string; apiKeyId?: string } = {},
    ): Principal {
        return {
            userId: ids.userId ?? null,
            apiKeyId: ids.apiKeyId ?? null,
            workspaceId,
            role,
            superAdmin: identity.superAdmin,
        };
    }

    private async fromToken(token: string, now: Date): Promise<Identity> {
        if (this.adminApiKey && safeEqual(token, this.adminApiKey)) return { kind: "admin", superAdmin: true };
        if (!token.startsWith(API_KEY_PREFIX)) throw new UnauthorizedError("Invalid API key");
        const apiKey = await this.accounts.findApiKeyByHash(tokenHash(token));
        if (!apiKey || apiKey.revokedAt || (apiKey.expiresAt && apiKey.expiresAt <= now)) {
            throw new UnauthorizedError("Invalid, expired or revoked API key");
        }
        if (!apiKey.lastUsedAt || now.getTime() - apiKey.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
            await this.accounts.touchApiKey(apiKey.id, now);
        }
        return { kind: "apiKey", apiKey, superAdmin: false };
    }

    private async fromSession(token: string): Promise<Identity | null> {
        const subject = this.sessions.verify(token);
        if (!subject || (await this.accounts.isSessionRevoked(tokenHash(token)))) return null;
        if (subject.kind === "admin") return this.adminApiKey ? { kind: "admin", superAdmin: true } : null;
        const user = await this.accounts.findUserById(subject.userId);
        if (!user || user.sessionVersion !== subject.version) return null;
        return { kind: "user", user, superAdmin: user.superAdmin };
    }
}
