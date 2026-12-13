import type { GeoData, IClickRepository, ILinkRepository } from "../../domain/repositories";
import type { IEventBus, IGeoLocator, Logger } from "../../domain/services";
import { clickView } from "../views";
import type { WebhookEmitter } from "../webhooks/WebhookEmitter";

export const CLICKS_CHANNEL = "klio:clicks";

/**
 * Traitement asynchrone d'un clic : géolocalisation (si pas déjà faite), diffusion
 * temps réel et webhook `click.created`. Idempotent : ne fait rien si le clic est déjà enrichi.
 */
export class ProcessClickUseCase {
    constructor(
        private readonly clicks: IClickRepository,
        private readonly links: ILinkRepository,
        private readonly geo: IGeoLocator,
        private readonly bus: IEventBus,
        private readonly webhooks: WebhookEmitter,
        private readonly logger: Logger,
    ) {}

    async execute(input: { clickId: string; ip: string | null }, now = new Date()): Promise<void> {
        const click = await this.clicks.findById(input.clickId);
        if (!click || click.enrichedAt) return;

        let geo: GeoData | null = click.countryCode
            ? { country: click.country, countryCode: click.countryCode, city: click.city }
            : null;
        const ip = input.ip ?? click.ip;
        if (!geo && ip) {
            geo = await this.geo.lookup(ip).catch((err) => {
                this.logger.warn({ err, clickId: click.id }, "geolocation failed");
                return null;
            });
        }

        if (!(await this.clicks.markEnriched(click.id, geo, now))) return;

        const link = await this.links.findById(click.linkId);
        if (!link) return;

        const view = clickView({ ...click, ...(geo ?? {}), enrichedAt: now });

        await this.bus
            .publish(CLICKS_CHANNEL, { type: "click", linkId: link.id, code: link.code, click: view })
            .catch((err) => this.logger.warn({ err }, "realtime publish failed"));

        if (!click.isBot) {
            await this.webhooks.emit(link, "click.created", { click: view }, click.id);
        }
    }
}
