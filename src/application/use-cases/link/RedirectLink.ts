// src/application/use-cases/link/RedirectLinkUseCase.ts
import { randomUUID } from "crypto";
import { LinkState } from "../../../domain/entities/Link";
import { ClickEvent } from "../../../domain/entities/ClickEvent";
import type { ILinkRepository } from "../../../domain/repositories/ILinkRepository";
import type { IClickRepository } from "../../../domain/repositories/IClickRepository";
import type { IJobQueue } from "../../../domain/services/IJobQueue.ts";

type RedirectLinkInput = {
    code: string;
    ip: string;
    userAgent: string;
    referer?: string | null;
};

type RedirectLinkOutput = {
    targetUrl: string;
    linkId: string;
    clickId: string;
};

export class RedirectLinkUseCase {
    constructor(
        private linkRepository: ILinkRepository,
        private clickRepository: IClickRepository,
        private jobQueue: IJobQueue,
    ) {}

    async execute(input: RedirectLinkInput): Promise<RedirectLinkOutput> {
        const { code, ip, userAgent, referer } = input;

        // 1. Retrouver le lien
        const link = await this.linkRepository.findByCode(code);
        if (!link) {
            throw new Error("LINK_NOT_FOUND");
        }

        // 2. Vérifier statut
        if (link.status !== LinkState.ACTIVE) {
            throw new Error("LINK_NOT_ACTIVE");
        }

        // 3. Vérifier expiration temporelle
        const now = new Date();
        if (link.expiresAt && link.expiresAt <= now) {
            // on peut aussi mettre à jour le statut en EXPIRED ici si tu veux
            await this.linkRepository.updateStatus(link.id, LinkState.EXPIRED);
            throw new Error("LINK_EXPIRED");
        }

        // 4. Vérifier maxClicks
        if (link.maxClicks != null) {
            const count = await this.clickRepository.countByLinkId(link.id);
            if (count >= link.maxClicks) {
                await this.linkRepository.updateStatus(link.id, LinkState.DISABLED);
                throw new Error("LINK_MAX_CLICKS_REACHED");
            }
        }

        // 5. Créer le ClickEvent (append-only)
        const click = new ClickEvent({
            id: randomUUID(),
            linkId: link.id,
            ip,
            userAgent,
            referer: referer ?? null,
            // country/city null pour l'instant, GeolocWorker les remplira plus tard
        });

        const savedClick = await this.clickRepository.create(click);

        // 6. Enqueue les jobs asynchrones (sans await complexe, juste fire-and-forget)
        // Geoloc
        await this.jobQueue.enqueue("geoloc", {
            clickId: savedClick.id,
            ip: savedClick.ip,
        });

        // Webhook si configuré
        if (link.WebhookUrl && link.WebhookSecret) {
            await this.jobQueue.enqueue("webhook", {
                linkId: link.id,
                clickId: savedClick.id,
            });
        }

        // SSE / temps réel
        await this.jobQueue.enqueue("sse", {
            linkId: link.id,
            code: link.code,
            clickId: savedClick.id,
            clickedAt: savedClick.clickedAt.toISOString(),
        });

        // 7. Retourner la target pour la redirection HTTP
        return {
            targetUrl: link.targetUrl,
            linkId: link.id,
            clickId: savedClick.id,
        };
    }
}