import type { Scope } from "../../domain/entities/Account";
import type { QrPlaceInput } from "../../domain/entities/QrPlace";
import { NotFoundError } from "../../domain/errors";
import type { IQrPlaceRepository, PageQuery } from "../../domain/repositories";

/** Lieux à QR code d'un workspace, et mesure de l'erreur des bases d'adresses IP sur leurs clics. */
export class QrPlaces {
    constructor(private readonly places: IQrPlaceRepository) {}

    list(scope: Scope, query: PageQuery & { search?: string; ids?: string[] }) {
        return this.places.list({ ...query, workspaceId: scope.workspaceId });
    }

    async get(scope: Scope, id: string) {
        await usablePlace(this.places, id, scope);
        return (await this.places.findById(id))!;
    }

    create(scope: Scope, input: QrPlaceInput) {
        return this.places.create(scope.workspaceId, input);
    }

    async update(scope: Scope, id: string, input: Partial<QrPlaceInput>) {
        await usablePlace(this.places, id, scope);
        return this.places.update(id, input);
    }

    async delete(scope: Scope, id: string) {
        await usablePlace(this.places, id, scope);
        await this.places.delete(id);
    }

    accuracy(scope: Scope, range: { from: Date; to: Date }) {
        return this.places.accuracy(scope.workspaceId, range);
    }
}

/** Le lieu doit appartenir au workspace du lien ; null : aucun lieu. */
export async function usablePlace(places: IQrPlaceRepository | null, id: string | null | undefined, scope: Scope) {
    if (!id) return null;
    const place = await places?.findById(id);
    if (!place || place.workspaceId !== scope.workspaceId) throw new NotFoundError("place");
    return place.id;
}
