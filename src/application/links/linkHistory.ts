import type { Principal, Scope } from "../../domain/entities/Account";
import type { Link } from "../../domain/entities/Link";
import { NotFoundError } from "../../domain/errors";
import type { ILinkFolderRepository } from "../../domain/repositories";

/** Auteur d'une action : utilisateur ou clé d'API (null : clé admin, tâche interne). */
export function actorOf(scope?: Scope): { byUserId: string | null; byApiKeyId: string | null } {
    const p = scope as Partial<Principal> | undefined;
    return { byUserId: p?.userId ?? null, byApiKeyId: p?.apiKeyId ?? null };
}

/** Champs suivis dans l'historique d'un lien (jamais de secret : mot de passe et webhook à part). */
const TRACKED = [
    "targetUrl",
    "title",
    "description",
    "imageUrl",
    "tags",
    "routing",
    "trackConversions",
    "publicStats",
    "securityMode",
    "domainHost",
    "folderId",
    "qrPlaceId",
    "expiresAt",
    "maxClicks",
    "status",
] as const;

const comparable = (v: unknown) => JSON.stringify(v instanceof Date ? v.toISOString() : (v ?? null));

/** Différences entre deux versions d'un lien : { champ: { from, to } }. */
export function linkChanges(before: Link, after: Link): Record<string, { from: unknown; to: unknown }> {
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const field of TRACKED) {
        if (comparable(before[field]) !== comparable(after[field])) {
            changes[field] = { from: before[field] ?? null, to: after[field] ?? null };
        }
    }
    if (before.passwordHash !== after.passwordHash) {
        changes.password = { from: before.passwordHash ? "set" : "none", to: after.passwordHash ? "set" : "none" };
    }
    if (before.webhookUrl !== after.webhookUrl) changes.webhookUrl = { from: before.webhookUrl, to: after.webhookUrl };
    return changes;
}

/** Le dossier doit appartenir au workspace du lien ; null : non classé. */
export async function usableFolder(folders: ILinkFolderRepository | null, folderId: string | null | undefined, scope: Scope) {
    if (!folderId) return null;
    const folder = await folders?.findById(folderId);
    if (!folder || folder.workspaceId !== scope.workspaceId) throw new NotFoundError("folder");
    return folder.id;
}
