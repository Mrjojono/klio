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

        // Déjà complet si la redirection a eu le pays et le réseau (base locale).
        const complete = click.countryCode != null && click.network != null;
        const ip = input.ip ?? click.ip;
        let geo: GeoData | null = null;
        if (!complete && ip) {
            const found = await this.geo.lookup(ip).catch((err) => {
                this.logger.warn({ err, clickId: click.id }, "geolocation failed");
                return null;
            });
            // Le pays déjà retenu (routage, CDN) reste celui du clic.
            // Une position dans un autre pays que celui retenu serait fausse sur la carte.
            const samePlace = found?.countryCode === click.countryCode;
            geo = found && click.countryCode
                ? {
                      ...found,
                      country: click.country,
                      countryCode: click.countryCode,
                      city: click.city ?? found.city,
                      latitude: click.latitude ?? (samePlace ? found.latitude : null),
                      longitude: click.longitude ?? (samePlace ? found.longitude : null),
                  }
                : found;
        }
        const isBot = click.isBot || geo?.network === "hosting";

        if (!(await this.clicks.markEnriched(click.id, geo, now, isBot))) return;

        const link = await this.links.findById(click.linkId);
        if (!link) return;

        const enriched = { ...click, ...(geo ?? {}), isBot, enrichedAt: now };
        const view = clickView(enriched);
        const { latitude, longitude } = enriched;
        const position = latitude != null && longitude != null ? { latitude, longitude } : null;

        await this.bus
            .publish(CLICKS_CHANNEL, { type: "click", workspaceId: link.workspaceId, linkId: link.id, code: link.code, position, click: view })
            .catch((err) => this.logger.warn({ err }, "realtime publish failed"));

        if (!isBot) {
            await this.webhooks.emit(link, "click.created", { click: view }, click.id);
        }
    }
}
