import { randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type {
    ApiKey,
    Invitation,
    MemberView,
    Membership,
    User,
    Workspace,
    WorkspaceRole,
    WorkspaceWithRole,
} from "../../domain/entities/Account";
import { ConflictError } from "../../domain/errors";
import type { IAccountRepository, NewApiKey, NewInvitation, NewUser, Page, PageQuery } from "../../domain/repositories";
import { isUniqueViolation, paginate } from "./mappers";

function slugify(name: string): string {
    const base = name
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);
    return base || "workspace";
}

export class PrismaAccountRepository implements IAccountRepository {
    constructor(private readonly prisma: PrismaClient) {}

    countUsers(): Promise<number> {
        return this.prisma.user.count();
    }

    findUserById(id: string): Promise<User | null> {
        return this.prisma.user.findUnique({ where: { id } });
    }

    findUserByEmail(email: string): Promise<User | null> {
        return this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    }

    async createUser(user: NewUser): Promise<User> {
        try {
            return await this.prisma.user.create({ data: { ...user, email: user.email.toLowerCase() } });
        } catch (err) {
            if (isUniqueViolation(err)) throw new ConflictError("EMAIL_TAKEN", "An account already uses this e-mail");
            throw err;
        }
    }

    async revokeSession(tokenHash: string, expiresAt: Date): Promise<void> {
        await this.prisma.revokedSession.deleteMany({ where: { expiresAt: { lte: new Date() } } });
        await this.prisma.revokedSession.upsert({ where: { tokenHash }, create: { tokenHash, expiresAt }, update: {} });
    }

    async isSessionRevoked(tokenHash: string): Promise<boolean> {
        return (await this.prisma.revokedSession.count({ where: { tokenHash } })) > 0;
    }

    async createPasswordReset(userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
        await this.prisma.passwordReset.deleteMany({ where: { OR: [{ userId }, { expiresAt: { lte: new Date() } }] } });
        await this.prisma.passwordReset.create({ data: { userId, tokenHash, expiresAt } });
    }

    async findPasswordResetUser(tokenHash: string, at: Date): Promise<User | null> {
        const row = await this.prisma.passwordReset.findFirst({ where: { tokenHash, usedAt: null, expiresAt: { gt: at } } });
        return row && this.findUserById(row.userId);
    }

    async consumePasswordReset(tokenHash: string, at: Date): Promise<string | null> {
        const { count } = await this.prisma.passwordReset.updateMany({ where: { tokenHash, usedAt: null, expiresAt: { gt: at } }, data: { usedAt: at } });
        if (!count) return null;
        return (await this.prisma.passwordReset.findUnique({ where: { tokenHash } }))?.userId ?? null;
    }

    updatePassword(userId: string, passwordHash: string): Promise<User> {
        return this.prisma.user.update({
            where: { id: userId },
            data: { passwordHash, sessionVersion: { increment: 1 } },
        });
    }

    async touchLogin(userId: string, at: Date): Promise<void> {
        await this.prisma.user.update({ where: { id: userId }, data: { lastLoginAt: at } });
    }

    async findWorkspace(idOrSlug: string): Promise<Workspace | null> {
        return this.prisma.workspace.findFirst({ where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] } });
    }

    async createWorkspace(name: string, ownerUserId: string | null): Promise<Workspace> {
        const base = slugify(name);
        // Le slug est unique : en cas de collision, suffixe aléatoire.
        for (let attempt = 0; attempt < 5; attempt++) {
            const slug = attempt === 0 ? base : `${base}-${randomBytes(3).toString("hex")}`;
            try {
                return await this.prisma.$transaction(async (tx) => {
                    const ws = await tx.workspace.create({ data: { name, slug } });
                    if (ownerUserId) {
                        await tx.membership.create({ data: { userId: ownerUserId, workspaceId: ws.id, role: "OWNER" } });
                    }
                    return ws;
                });
            } catch (err) {
                if (!isUniqueViolation(err)) throw err;
            }
        }
        throw new ConflictError("SLUG_TAKEN", "Could not find a free workspace slug");
    }

    renameWorkspace(id: string, name: string): Promise<Workspace> {
        return this.prisma.workspace.update({ where: { id }, data: { name } });
    }

    async deleteWorkspace(id: string): Promise<void> {
        await this.prisma.workspace.delete({ where: { id } });
    }

    async listWorkspaces(query: PageQuery): Promise<Page<Workspace>> {
        const rows = await this.prisma.workspace.findMany({
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        return paginate(rows, query.limit);
    }

    async workspacesOf(userId: string): Promise<WorkspaceWithRole[]> {
        const rows = await this.prisma.membership.findMany({
            where: { userId },
            include: { workspace: true },
            orderBy: { createdAt: "asc" },
        });
        return rows.map((m) => ({ ...m.workspace, role: m.role }));
    }

    findMembership(userId: string, workspaceId: string): Promise<Membership | null> {
        return this.prisma.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } });
    }

    async listMembers(workspaceId: string): Promise<MemberView[]> {
        const rows = await this.prisma.membership.findMany({
            where: { workspaceId },
            include: { user: { select: { email: true, name: true } } },
            orderBy: { createdAt: "asc" },
        });
        return rows.map(({ user, ...m }) => ({ ...m, email: user.email, name: user.name }));
    }

    upsertMembership(userId: string, workspaceId: string, role: WorkspaceRole): Promise<Membership> {
        return this.prisma.membership.upsert({
            where: { userId_workspaceId: { userId, workspaceId } },
            create: { userId, workspaceId, role },
            update: { role },
        });
    }

    async removeMembership(userId: string, workspaceId: string): Promise<void> {
        await this.prisma.membership.deleteMany({ where: { userId, workspaceId } });
    }

    countOwners(workspaceId: string): Promise<number> {
        return this.prisma.membership.count({ where: { workspaceId, role: "OWNER" } });
    }

    createApiKey(key: NewApiKey): Promise<ApiKey> {
        return this.prisma.apiKey.create({ data: key });
    }

    findApiKeyByHash(keyHash: string): Promise<ApiKey | null> {
        return this.prisma.apiKey.findUnique({ where: { keyHash } });
    }

    listApiKeys(workspaceId: string): Promise<ApiKey[]> {
        return this.prisma.apiKey.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" } });
    }

    async revokeApiKey(id: string, workspaceId: string, at: Date): Promise<boolean> {
        const { count } = await this.prisma.apiKey.updateMany({
            where: { id, workspaceId, revokedAt: null },
            data: { revokedAt: at },
        });
        return count === 1;
    }

    async touchApiKey(id: string, at: Date): Promise<void> {
        await this.prisma.apiKey.updateMany({ where: { id }, data: { lastUsedAt: at } });
    }

    createInvitation(invitation: NewInvitation): Promise<Invitation> {
        return this.prisma.invitation.create({ data: { ...invitation, email: invitation.email.toLowerCase() } });
    }

    findInvitationByHash(tokenHash: string): Promise<Invitation | null> {
        return this.prisma.invitation.findUnique({ where: { tokenHash } });
    }

    listInvitations(workspaceId: string): Promise<Invitation[]> {
        return this.prisma.invitation.findMany({
            where: { workspaceId, acceptedAt: null },
            orderBy: { createdAt: "desc" },
        });
    }

    findInvitation(id: string, workspaceId: string): Promise<Invitation | null> {
        return this.prisma.invitation.findFirst({ where: { id, workspaceId } });
    }

    async renewInvitation(id: string, workspaceId: string, patch: Pick<Invitation, "tokenHash" | "expiresAt">): Promise<Invitation | null> {
        const { count } = await this.prisma.invitation.updateMany({ where: { id, workspaceId, acceptedAt: null }, data: patch });
        return count === 1 ? this.findInvitation(id, workspaceId) : null;
    }

    async deleteInvitation(id: string, workspaceId: string): Promise<boolean> {
        const { count } = await this.prisma.invitation.deleteMany({ where: { id, workspaceId } });
        return count === 1;
    }

    async acceptInvitation(id: string, at: Date): Promise<boolean> {
        const { count } = await this.prisma.invitation.updateMany({
            where: { id, acceptedAt: null },
            data: { acceptedAt: at },
        });
        return count === 1;
    }
}
