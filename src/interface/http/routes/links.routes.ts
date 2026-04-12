import type { FastifyInstance } from "fastify";
import QRCode from "qrcode";
import {
    CreateLinkSchema,
    GetLinkStatsQuerySchema,
    UpdateLinkSchema,
    UpdateLinkStatusSchema,
} from "../schemas/link.schema";
import { CreateLinkUseCase } from "../../../application/use-cases/link/CreateLink.ts";
import { GetLinkStatsUseCase } from "../../../application/use-cases/link/GetLinkStats";
import { PrismaLinkRepository } from "../../../infrastructure/repositories/PrismaLinkRepository";
import { BullMQJobQueue } from "../../../infrastructure/queue/BullMQJobQueue";
import {RedirectLinkUseCase} from "../../../application/use-cases/link/RedirectLink.ts";
import {PrismaClickRepository} from "../../../infrastructure/repositories/PrismaClickRepository.ts";
import { PrismaWebhookRepository } from "../../../infrastructure/repositories/PrismaWebhookRepository";
import type { Link } from "../../../domain/entities/Link";
import { AnchorLinkTraceUseCase } from "../../../application/use-cases/link/AnchorLinkTraceUseCase";

type LinkResponse = {
    id: string;
    code: string;
    targetUrl: string;
    expiresAt: Date | null | undefined;
    maxClicks: number | null;
    webhookUrl: string | null | undefined;
    webhookConfigured: boolean;
    status: string;
};

function toLinkResponse(link: Link): LinkResponse {
    return {
        id: link.id,
        code: link.code,
        targetUrl: link.targetUrl,
        expiresAt: link.expiresAt,
        maxClicks: link.maxClicks,
        webhookUrl: link.WebhookUrl,
        webhookConfigured: Boolean(link.WebhookUrl && link.WebhookSecret),
        status: link.status,
    };
}

export async function linkRoutes(app: FastifyInstance) {
    const linkRepository = new PrismaLinkRepository(app.prisma);
    const clickRepo = new PrismaClickRepository(app.prisma);
    const webhookRepo = new PrismaWebhookRepository(app.prisma);
    const jobQueue = new BullMQJobQueue();

    const anchorUseCase = new AnchorLinkTraceUseCase(linkRepository, clickRepo);


    const redirectLinkUseCase = new RedirectLinkUseCase(
        linkRepository,
        clickRepo,
        jobQueue,
    );
    const createLinkUseCase = new CreateLinkUseCase(linkRepository);
    const getLinkStatsUseCase = new GetLinkStatsUseCase(
        linkRepository,
        clickRepo,
        webhookRepo,
    );



    app.post("/links", async (req, reply) => {
        const data = CreateLinkSchema.parse(req.body);

        const input = {
            targetUrl: data.targetUrl,
            expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
            maxClicks: data.maxClicks,
            webhookUrl: data.webhookUrl ?? null,
            webhookSecret: data.webhookSecret ?? null,
            // plus tard: userId: req.user.id,
        };

        try {
            const link = await createLinkUseCase.execute(input);
            return reply.status(201).send(toLinkResponse(link));
        } catch (error) {
            req.log.error({ err: error }, "Error creating link");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });


    app.get("/links", async (req, reply) => {
        try {
            const links = await linkRepository.findAll();
            return reply.send(links.map(toLinkResponse));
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

            return reply.send(toLinkResponse(link));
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
            return reply.send(toLinkResponse(saved));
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

    app.get("/links/:id/stats", async (req, reply) => {
        const { id } = req.params as { id: string };
        const query = GetLinkStatsQuerySchema.parse(req.query);

        try {
            const stats = await getLinkStatsUseCase.execute({
                linkId: id,
                recentWebhookLimit: query.webhookLimit,
            });
            return reply.send(stats);
        } catch (error: any) {
            if (error.message === "LINK_NOT_FOUND") {
                return reply.status(404).send({ message: "Link not found" });
            }
            req.log.error({ err: error }, "Error getting link stats");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });

    app.get("/:code", async (req, reply) => {
        const { code } = req.params as { code: string };

        const ip =
            (req.headers["x-forwarded-for"] as string) ||
            req.socket.remoteAddress ||
            "0.0.0.0";

        const userAgent = (req.headers["user-agent"] as string) || "unknown";
        const referer = (req.headers["referer"] as string) || null;

        try {
            const result = await redirectLinkUseCase.execute({
                code,
                ip,
                userAgent,
                referer,
            });

            return reply.redirect(result.targetUrl, 302);
        } catch (err: any) {
            if (
                err.message === "LINK_NOT_FOUND" ||
                err.message === "LINK_NOT_ACTIVE" ||
                err.message === "LINK_EXPIRED" ||
                err.message === "LINK_MAX_CLICKS_REACHED"
            ) {
                return reply.status(404).send({ message: "Link not available" });
            }

            req.log.error({ err }, "Error in redirect");
            return reply.status(500).send({ message: "Internal Server Error" });
        }
    });

    app.get("/links/:code/qr", async (req, reply) => {
        const { code } = req.params as { code: string };

        const link = await linkRepository.findByCode(code);
        if (!link) {
            return reply.status(404).send({ message: "Link not found" });
        }

        const baseUrl = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
        const fullUrl = `${baseUrl}/${link.code}`;

        // Générer un buffer PNG
        const pngBuffer = await QRCode.toBuffer(fullUrl, {
            type: "png",
            errorCorrectionLevel: "H",
            margin: 2,
            width: 256,
        });

        reply.header("Content-Type", "image/png");
        return reply.send(pngBuffer);
    });

    app.post("/links/:code/anchor", async (req, reply) => {
        const { code } = req.params as { code: string };

        try {
            const result = await anchorUseCase.execute({ code });
            return reply.send(result);
        } catch (err: any) {
            if (err.message === "LINK_NOT_FOUND") {
                return reply.status(404).send({ message: "Link not found" });
            }

            const errorMessage =
                err instanceof Error ? err.message : "Unknown anchor error";
            const errorStack =
                process.env.NODE_ENV !== "production" && err instanceof Error
                    ? err.stack
                    : undefined;

            req.log.error({ err, errorMessage }, "Error anchoring link trace");
            return reply
                .status(500)
                .send({
                    message: "Failed to anchor link trace",
                    error: errorMessage,
                    stack: errorStack,
                });
        }
    });

}
