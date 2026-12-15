import type { Scope } from "../../domain/entities/Account";
import type { Link } from "../../domain/entities/Link";
import { NotFoundError } from "../../domain/errors";
import type { ILinkRepository } from "../../domain/repositories";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Les routes acceptent indifféremment l'id (UUID) ou le code court d'un lien.
 * Avec une portée, un lien d'un autre workspace est introuvable (404, rien n'est révélé).
 */
export async function resolveLink(links: ILinkRepository, ref: string, scope?: Scope): Promise<Link> {
    const link = UUID.test(ref) ? await links.findById(ref) : await links.findByCode(ref);
    if (!link || (scope && link.workspaceId !== scope.workspaceId)) throw new NotFoundError("Link");
    return link;
}
