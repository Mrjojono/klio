import type { Link } from "../../domain/entities/Link";
import { NotFoundError } from "../../domain/errors";
import type { ILinkRepository } from "../../domain/repositories";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Les routes acceptent indifféremment l'id (UUID) ou le code court d'un lien. */
export async function resolveLink(links: ILinkRepository, ref: string): Promise<Link> {
    const link = UUID.test(ref) ? await links.findById(ref) : await links.findByCode(ref);
    if (!link) throw new NotFoundError("Link");
    return link;
}
