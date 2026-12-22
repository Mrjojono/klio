import {
    DEFAULT_WORKSPACE_ID,
    roleAtLeast,
    type ApiKey,
    type Invitation,
    type MemberView,
    type Principal,
    type Workspace,
    type WorkspaceRole,
    type WorkspaceWithRole,
} from "../../domain/entities/Account";
import { BusinessRuleError, ForbiddenError, NotFoundError } from "../../domain/errors";
import type { IAccountRepository, Page, PageQuery } from "../../domain/repositories";
import type { Identity } from "./Authenticator";
import type { InvitationMailer } from "./InvitationMailer";
import { newApiKey, newInvitationToken, tokenHash } from "./tokens";

const INVITATION_TTL_MS = 7 * 86_400_000;

/** `emailed` : faux, le lien est à transmettre à la main. */
export type SentInvitation = { invitation: Invitation; token: string; emailed: boolean };

function requireRole(p: Principal, min: WorkspaceRole) {
    if (!roleAtLeast(p.role, min)) throw new ForbiddenError(`This action needs the ${min} role`);
}

/** On ne donne jamais un rôle plus fort que le sien. */
function requireGrantable(p: Principal, role: WorkspaceRole) {
    if (!roleAtLeast(p.role, role)) throw new ForbiddenError(`You cannot grant the ${role} role`);
}

/** Workspaces, membres, invitations et clés d'API. Chaque méthode reste dans le workspace du principal. */
export class WorkspaceAdmin {
    constructor(
        private readonly repo: IAccountRepository,
        private readonly mail: InvitationMailer | null = null,
    ) {}

    /** Workspaces visibles : ceux du membre ; tous pour le super-admin. */
    async list(identity: Identity, query: PageQuery): Promise<Page<WorkspaceWithRole>> {
        if (identity.kind === "user" && !identity.superAdmin) {
            const items = await this.repo.workspacesOf(identity.user.id);
            return { items, nextCursor: null };
        }
        if (identity.kind === "apiKey") {
            const ws = await this.repo.findWorkspace(identity.apiKey.workspaceId);
            return { items: ws ? [{ ...ws, role: identity.apiKey.role }] : [], nextCursor: null };
        }
        const page = await this.repo.listWorkspaces(query);
        const mine =
            identity.kind === "user"
                ? new Map((await this.repo.workspacesOf(identity.user.id)).map((w) => [w.id, w.role]))
                : new Map<string, WorkspaceRole>();
        return { items: page.items.map((w) => ({ ...w, role: mine.get(w.id) ?? "OWNER" })), nextCursor: page.nextCursor };
    }

    /** Un compte crée des workspaces dont il devient owner ; la clé admin crée des workspaces sans membre. */
    async create(identity: Identity, name: string): Promise<Workspace> {
        if (identity.kind === "apiKey") throw new ForbiddenError("API keys cannot create workspaces");
        return this.repo.createWorkspace(name, identity.kind === "user" ? identity.user.id : null);
    }

    async current(p: Principal): Promise<WorkspaceWithRole> {
        const ws = await this.repo.findWorkspace(p.workspaceId);
        if (!ws) throw new NotFoundError("Workspace");
        return { ...ws, role: p.role };
    }

    async rename(p: Principal, name: string): Promise<Workspace> {
        requireRole(p, "ADMIN");
        return this.repo.renameWorkspace(p.workspaceId, name);
    }

    /** Supprime le workspace et toutes ses données. Le slug doit être recopié pour confirmer. */
    async delete(p: Principal, confirmSlug: string): Promise<void> {
        requireRole(p, "OWNER");
        if (p.workspaceId === DEFAULT_WORKSPACE_ID) throw new BusinessRuleError("DEFAULT_WORKSPACE", "The default workspace cannot be deleted");
        const ws = await this.current(p);
        if (ws.slug !== confirmSlug) throw new BusinessRuleError("CONFIRMATION_MISMATCH", "Type the workspace slug to confirm");
        await this.repo.deleteWorkspace(ws.id);
    }

    // --- Membres --------------------------------------------------------------------------

    members(p: Principal): Promise<MemberView[]> {
        return this.repo.listMembers(p.workspaceId);
    }

    async changeRole(p: Principal, userId: string, role: WorkspaceRole): Promise<void> {
        requireRole(p, "ADMIN");
        const target = await this.repo.findMembership(userId, p.workspaceId);
        if (!target) throw new NotFoundError("Member");
        // Un admin ne touche ni aux owners ni au rôle d'owner.
        requireGrantable(p, role);
        requireGrantable(p, target.role);
        if (target.role === "OWNER" && role !== "OWNER") await this.keepAnOwner(p.workspaceId);
        await this.repo.upsertMembership(userId, p.workspaceId, role);
    }

    /** Retirer un membre (ADMIN), ou quitter le workspace soi-même. */
    async removeMember(p: Principal, userId: string): Promise<void> {
        const target = await this.repo.findMembership(userId, p.workspaceId);
        if (!target) throw new NotFoundError("Member");
        if (userId !== p.userId) {
            requireRole(p, "ADMIN");
            requireGrantable(p, target.role);
        }
        if (target.role === "OWNER") await this.keepAnOwner(p.workspaceId);
        await this.repo.removeMembership(userId, p.workspaceId);
    }

    private async keepAnOwner(workspaceId: string) {
        if ((await this.repo.countOwners(workspaceId)) <= 1) {
            throw new BusinessRuleError("LAST_OWNER", "A workspace needs at least one owner");
        }
    }

    // --- Invitations ----------------------------------------------------------------------

    /** Renvoie le jeton une seule fois : il n'est stocké que haché. */
    async invite(p: Principal, email: string, role: WorkspaceRole, now = new Date()): Promise<SentInvitation> {
        requireRole(p, "ADMIN");
        requireGrantable(p, role);
        const token = newInvitationToken();
        const invitation = await this.repo.createInvitation({
            workspaceId: p.workspaceId,
            email,
            role,
            tokenHash: tokenHash(token),
            invitedByUserId: p.userId,
            expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
        });
        return this.deliver(invitation, token);
    }

    /** Renvoie l'invitation avec un nouveau lien : le jeton d'origine n'est pas conservé, il cesse de marcher. */
    async resendInvitation(p: Principal, id: string, now = new Date()): Promise<SentInvitation> {
        requireRole(p, "ADMIN");
        const existing = await this.repo.findInvitation(id, p.workspaceId);
        if (!existing) throw new NotFoundError("Invitation");
        // Le lien donne le rôle : un admin n'en obtient pas un pour une invitation d'owner.
        requireGrantable(p, existing.role);
        const token = newInvitationToken();
        const invitation = await this.repo.renewInvitation(id, p.workspaceId, {
            tokenHash: tokenHash(token),
            expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
        });
        if (!invitation) throw new NotFoundError("Invitation");
        return this.deliver(invitation, token);
    }

    private async deliver(invitation: Invitation, token: string): Promise<SentInvitation> {
        const ws = this.mail && (await this.repo.findWorkspace(invitation.workspaceId));
        const emailed = Boolean(ws && (await this.mail!.send(invitation, token, ws.name)));
        return { invitation, token, emailed };
    }

    async invitations(p: Principal): Promise<Invitation[]> {
        requireRole(p, "ADMIN");
        return this.repo.listInvitations(p.workspaceId);
    }

    async revokeInvitation(p: Principal, id: string): Promise<void> {
        requireRole(p, "ADMIN");
        if (!(await this.repo.deleteInvitation(id, p.workspaceId))) throw new NotFoundError("Invitation");
    }

    // --- Clés d'API -----------------------------------------------------------------------

    /** Renvoie la clé une seule fois. Son rôle ne dépasse pas celui de son créateur. */
    async createApiKey(
        p: Principal,
        input: { name: string; role: WorkspaceRole; expiresAt?: Date | null },
    ): Promise<{ apiKey: ApiKey; key: string }> {
        requireRole(p, "ADMIN");
        requireGrantable(p, input.role);
        const { key, prefix } = newApiKey();
        const apiKey = await this.repo.createApiKey({
            workspaceId: p.workspaceId,
            name: input.name,
            prefix,
            keyHash: tokenHash(key),
            role: input.role,
            createdByUserId: p.userId,
            expiresAt: input.expiresAt ?? null,
        });
        return { apiKey, key };
    }

    async apiKeys(p: Principal): Promise<ApiKey[]> {
        requireRole(p, "ADMIN");
        return this.repo.listApiKeys(p.workspaceId);
    }

    async revokeApiKey(p: Principal, id: string, now = new Date()): Promise<void> {
        requireRole(p, "ADMIN");
        if (!(await this.repo.revokeApiKey(id, p.workspaceId, now))) throw new NotFoundError("API key");
    }
}
