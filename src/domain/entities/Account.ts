/** Comptes, workspaces et droits (ADR-005). */

export const WORKSPACE_ROLES = ["VIEWER", "MEMBER", "ADMIN", "OWNER"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/** Workspace qui reçoit les données d'avant le multi-tenant, et celui du mode ouvert. */
export const DEFAULT_WORKSPACE_ID = "00000000-0000-0000-0000-000000000001";

export function roleAtLeast(role: WorkspaceRole, min: WorkspaceRole): boolean {
    return WORKSPACE_ROLES.indexOf(role) >= WORKSPACE_ROLES.indexOf(min);
}

export type User = {
    id: string;
    email: string;
    name: string;
    passwordHash: string;
    superAdmin: boolean;
    sessionVersion: number;
    createdAt: Date;
    lastLoginAt: Date | null;
};

export type Workspace = {
    id: string;
    name: string;
    slug: string;
    createdAt: Date;
};

export type Membership = {
    id: string;
    userId: string;
    workspaceId: string;
    role: WorkspaceRole;
    createdAt: Date;
};

export type MemberView = Membership & { email: string; name: string };
export type WorkspaceWithRole = Workspace & { role: WorkspaceRole };

export type ApiKey = {
    id: string;
    workspaceId: string;
    name: string;
    prefix: string;
    keyHash: string;
    role: WorkspaceRole;
    createdByUserId: string | null;
    createdAt: Date;
    lastUsedAt: Date | null;
    expiresAt: Date | null;
    revokedAt: Date | null;
};

export type Invitation = {
    id: string;
    workspaceId: string;
    email: string;
    role: WorkspaceRole;
    tokenHash: string;
    invitedByUserId: string | null;
    createdAt: Date;
    expiresAt: Date;
    acceptedAt: Date | null;
};

/**
 * Qui fait la requête, et sur quel workspace. Construit par l'authentification,
 * passé à chaque cas d'usage de gestion : c'est la frontière d'isolation.
 */
export type Principal = {
    /** null : clé admin, clé d'API ou mode ouvert. */
    userId: string | null;
    apiKeyId: string | null;
    workspaceId: string;
    role: WorkspaceRole;
    superAdmin: boolean;
};

/** Portée minimale d'une opération de gestion : le workspace de la requête. */
export type Scope = { workspaceId: string };
