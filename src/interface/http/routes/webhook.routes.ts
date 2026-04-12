import type { FastifyInstance } from "fastify";
import { ConfigureWebhookUseCase } from "../../../application/use-cases/link/ConfigureWebhook";
import {
    ConfigureWebhookSchema,
    WebhookDeliveriesQuerySchema,
} from "../schemas/webhook.schema";
import { PrismaLinkRepository } from "../../../infrastructure/repositories/PrismaLinkRepository";
import { PrismaWebhookRepository } from "../../../infrastructure/repositories/PrismaWebhookRepository";

export async function webhookRoutes(app: FastifyInstance) {
    const linkRepository = new PrismaLinkRepository(app.prisma);
    const webhookRepository = new PrismaWebhookRepository(app.prisma);
    const configureWebhookUseCase = new ConfigureWebhookUseCase(linkRepository);

    app.put("/links/:id/webhook", async (req, reply) => {
        const { id } = req.params as { id: string };
        const data = ConfigureWebhookSchema.parse(req.body);

        try {
            const link = await configureWebhookUseCase.execute({
                linkId: id,
                webhookUrl: data.webhookUrl,
                webhookSecret: data.webhookSecret,
            });

            return reply.send({
                id: link.id,
                webhookUrl: link.WebhookUrl,
                webhookConfigured: Boolean(link.WebhookUrl && link.WebhookSecret),
            });
        } catch (error: any) {
            if (error.message === "LINK_NOT_FOUND") {
                return reply.status(404).send({ message: "Link not found" });
            }
            req.log.error({ err: error }, "Error configuring webhook");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });

    app.delete("/links/:id/webhook", async (req, reply) => {
        const { id } = req.params as { id: string };

        try {
            await configureWebhookUseCase.execute({
                linkId: id,
                webhookUrl: null,
                webhookSecret: null,
            });
            return reply.status(204).send();
        } catch (error: any) {
            if (error.message === "LINK_NOT_FOUND") {
                return reply.status(404).send({ message: "Link not found" });
            }
            req.log.error({ err: error }, "Error removing webhook");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });

    app.get("/links/:id/webhooks/deliveries", async (req, reply) => {
        const { id } = req.params as { id: string };
        const query = WebhookDeliveriesQuerySchema.parse(req.query);

        try {
            const link = await linkRepository.findById(id);
            if (!link) {
                return reply.status(404).send({ message: "Link not found" });
            }

            const deliveries = await webhookRepository.findRecentSummariesByLinkId(
                id,
                query.limit,
            );

            return reply.send({
                linkId: id,
                count: deliveries.length,
                deliveries,
            });
        } catch (error) {
            req.log.error({ err: error }, "Error fetching webhook deliveries");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });
}
