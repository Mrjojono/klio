import { Worker, Job } from "bullmq";
import IORedis from "ioredis";
import { PrismaClient } from "@prisma/client";
import { createHmac } from "crypto";
import type { WebhookJobPayload } from "../jobs/webhook.job";

const connection = new IORedis({
    host: process.env.REDIS_HOST ?? "localhost",
    port: Number(process.env.REDIS_PORT ?? 6379),
    maxRetriesPerRequest: null,
});

const prisma = new PrismaClient();

function signPayload(secret: string, payload: string): string {
    return createHmac("sha256", secret).update(payload).digest("hex");
}

export const webhookWorker = new Worker<WebhookJobPayload>(
    "webhook",
    async (job: Job<WebhookJobPayload>) => {
        const { linkId, clickId } = job.data;

        console.log("[WebhookWorker] processing linkId:", linkId, "clickId:", clickId);

        const link = await prisma.link.findUnique({ where: { id: linkId } });
        if (!link || !link.webhookUrl || !link.webhookSecret) {
            console.log("[WebhookWorker] link or webhook config missing, skipping");
            return;
        }

        const click = await prisma.clickEvent.findUnique({ where: { id: clickId } });
        if (!click) {
            console.log("[WebhookWorker] click not found, skipping");
            return;
        }

        const payload = {
            event: "click.created",
            link: {
                id: link.id,
                code: link.code,
                targetUrl: link.targetUrl,
            },
            click: {
                id: click.id,
                ip: click.ip,
                country: click.country,
                city: click.city,
                userAgent: click.userAgent,
                referer: click.referer,
                clickedAt: click.clickedAt.toISOString(),
            },
            sentAt: new Date().toISOString(),
        };

        const body = JSON.stringify(payload);
        const signature = signPayload(link.webhookSecret, body);
        const timestamp = Date.now().toString();

        // enregistrement d'une WebhookDelivery (optionnel pour démarrer)
        await prisma.webhookDelivery.create({
            data: {
                id: crypto.randomUUID(),
                linkId: link.id,
                clickId: click.id,
                payload, // Prisma JSON
                status: "PENDING",
                attempts: job.attemptsMade + 1,
            },
        });

        try {
            const res = await fetch(link.webhookUrl, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-LinkPulse-Signature": signature,
                    "X-LinkPulse-Timestamp": timestamp,
                },
                body,
            });

            const ok = res.ok;

            await prisma.webhookDelivery.create({
                data: {
                    id: crypto.randomUUID(),
                    linkId: link.id,
                    clickId: click.id,
                    payload,
                    status: ok ? "DELIVERED" : "FAILED",
                    attempts: job.attemptsMade + 1,
                },
            });

            if (!ok) {
                throw new Error(`Webhook responded with status ${res.status}`);
            }

            console.log("[WebhookWorker] delivered webhook for click", click.id);
        } catch (e) {
            console.error("[WebhookWorker] error delivering webhook", e);

            await prisma.webhookDelivery.create({
                data: {
                    id: crypto.randomUUID(),
                    linkId: link.id,
                    clickId: click.id,
                    payload,
                    status: "FAILED",
                    attempts: job.attemptsMade + 1,
                },
            });

            // si on throw, BullMQ réessaie selon "attempts" + "backoff"
            throw e;
        }
    },
    { connection },
);
