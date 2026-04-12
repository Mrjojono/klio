import { Worker, Job } from "bullmq";
import IORedis from "ioredis";
import { PrismaClient } from "@prisma/client";
import type { ExpirationJobPayload } from "../jobs/expiration.job";

const connection = new IORedis({
    host: process.env.REDIS_HOST ?? "localhost",
    port: Number(process.env.REDIS_PORT ?? 6379),
    maxRetriesPerRequest: null,
});

const prisma = new PrismaClient();

export const expirationWorker = new Worker<ExpirationJobPayload>(
    "expiration",
    async (job: Job<ExpirationJobPayload>) => {
        console.log("[ExpirationWorker] running expiration job");

        const now = new Date();


        const expiredByTime = await prisma.link.updateMany({
            where: {
                status: "ACTIVE",
                expiresAt: { lte: now },
            },
            data: {
                status: "EXPIRED",
            },
        });

        console.log("[ExpirationWorker] expired by time:", expiredByTime.count);

        // 2. Désactiver les liens par maxClicks
        const linksWithMax = await prisma.link.findMany({
            where: {
                status: "ACTIVE",
                maxClicks: { not: null },
            },
            select: {
                id: true,
                maxClicks: true,
            },
        });

        let disabledCount = 0;

        for (const link of linksWithMax) {
            const count = await prisma.clickEvent.count({
                where: { linkId: link.id },
            });

            if (link.maxClicks != null && count >= link.maxClicks) {
                await prisma.link.update({
                    where: { id: link.id },
                    data: { status: "DISABLED" },
                });
                disabledCount++;
            }
        }

        console.log("[ExpirationWorker] disabled by clicks:", disabledCount);
    },
    { connection },
);
