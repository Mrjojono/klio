import type { Scope } from "../../domain/entities/Account";
import { randomUUID } from "node:crypto";
import type { Conversion, ConversionType } from "../../domain/entities/Conversion";
import { NotFoundError } from "../../domain/errors";
import type { IClickRepository, IConversionRepository, ILinkRepository } from "../../domain/repositories";
import type { WebhookEmitter } from "../webhooks/WebhookEmitter";

export type TrackConversionInput = {
    clickId: string;
    type: ConversionType;
    name?: string | null;
    amount?: number | null;
    currency?: string | null;
    externalId?: string | null;
    metadata?: Record<string, unknown> | null;
};

/** Attribue une conversion (lead, vente…) au clic qui l'a amenée, via le paramètre klio_id. */
export class TrackConversionUseCase {
    constructor(
        private readonly clicks: IClickRepository,
        private readonly links: ILinkRepository,
        private readonly conversions: IConversionRepository,
        private readonly webhooks: WebhookEmitter,
    ) {}

    async execute(input: TrackConversionInput, scope?: Scope): Promise<{ conversion: Conversion; created: boolean }> {
        const click = await this.clicks.findById(input.clickId);
        if (!click) throw new NotFoundError("Click");
        const link = await this.links.findById(click.linkId);
        // Un clic d'un autre workspace est introuvable.
        if (!link || (scope && link.workspaceId !== scope.workspaceId)) throw new NotFoundError("Click");

        const result = await this.conversions.create({
            id: randomUUID(),
            linkId: link.id,
            clickId: click.id,
            type: input.type,
            name: input.name ?? null,
            amount: input.amount ?? null,
            currency: input.currency?.toUpperCase() ?? null,
            externalId: input.externalId ?? null,
            metadata: input.metadata ?? null,
        });

        if (result.created) {
            const c = result.conversion;
            await this.webhooks.emit(
                link,
                "conversion.created",
                {
                    conversion: {
                        id: c.id,
                        clickId: c.clickId,
                        type: c.type,
                        name: c.name,
                        amount: c.amount,
                        currency: c.currency,
                        externalId: c.externalId,
                        metadata: c.metadata,
                        createdAt: c.createdAt.toISOString(),
                    },
                },
                click.id,
            );
        }
        return result;
    }
}
