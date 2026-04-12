import type { FastifyInstance } from "fastify";
import {
    CreateLinkSchema,
    UpdateLinkSchema,
    UpdateLinkStatusSchema,
} from "../schemas/link.schema";
import { CreateLinkUseCase } from "../../../application/use-cases/link/CreateLink.ts";
import { PrismaLinkRepository } from "../../../infrastructure/repositories/PrismaLinkRepository";

export async function linkRoutes(app: FastifyInstance) {
    const linkRepository = new PrismaLinkRepository(app.prisma);
    const createLinkUseCase = new CreateLinkUseCase(linkRepository);


    app.post("/links", async (req, reply) => {
        const data = CreateLinkSchema.parse(req.body);

        const input = {
            targetUrl: data.targetUrl,
            expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
            maxClicks: data.maxClicks ?? null,
            webhookUrl: data.webhookUrl ?? null,
            webhookSecret: data.webhookSecret ?? null,
            // plus tard: userId: req.user.id,
        };

        try {
            const link = await createLinkUseCase.execute(input);
            return reply.status(201).send(link);
        } catch (error) {
            req.log.error({ err: error }, "Error creating link");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });


    app.get("/links", async (req, reply) => {
        try {
            const links = await linkRepository.findAll();
            return reply.send(links);
        } catch (error) {
            req.log.error({ err: error }, "Error fetching all links");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });


    app.get("/links/:code", async (req, reply) => {
        const { code } = req.params as { code: string };

        try {
            const link = await linkRepository.findByCode(code);

            if (!link) {
                return reply.status(404).send({ message: "Link not found" });
            }

            return reply.send(link);
        } catch (error) {
            req.log.error({ err: error }, "Error fetching link by code");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });


    app.patch("/links/:id", async (req, reply) => {
        const { id } = req.params as { id: string };
        const data = UpdateLinkSchema.parse(req.body);

        try {
            const existing = await linkRepository.findById(id);
            if (!existing) {
                return reply.status(404).send({ message: "Link not found" });
            }


            const updatedLink = existing.cloneWith({
                targetUrl: data.targetUrl ?? existing.targetUrl,
                expiresAt: data.expiresAt ? new Date(data.expiresAt) : existing.expiresAt,
                maxClicks:
                    data.maxClicks !== undefined ? data.maxClicks : existing.maxClicks,
                webhookUrl: data.webhookUrl ?? existing.WebhookUrl,
                webhookSecret: data.webhookSecret ?? existing.WebhookSecret,
            });

            const saved = await linkRepository.updateLink(id, updatedLink);
            return reply.send(saved);
        } catch (error) {
            req.log.error({ err: error }, "Error updating link");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });


    app.patch("/links/:id/status", async (req, reply) => {
        const { id } = req.params as { id: string };
        const data = UpdateLinkStatusSchema.parse(req.body);

        try {
            const existing = await linkRepository.findById(id);
            if (!existing) {
                return reply.status(404).send({ message: "Link not found" });
            }

            await linkRepository.updateStatus(id, data.status);
            return reply.status(204).send();
        } catch (error) {
            req.log.error({ err: error }, "Error updating link status");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });


    app.delete("/links/:id", async (req, reply) => {
        const { id } = req.params as { id: string };

        try {
            const existing = await linkRepository.findById(id);
            if (!existing) {
                return reply.status(404).send({ message: "Link not found" });
            }

            await linkRepository.deleteLink(id);
            return reply.status(204).send();
        } catch (error) {
            req.log.error({ err: error }, "Error deleting link");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });
}