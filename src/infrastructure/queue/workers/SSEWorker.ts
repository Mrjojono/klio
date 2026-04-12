import { Worker, Job } from "bullmq";
import Redis from "ioredis";

const connection = new Redis({
    host: process.env.REDIS_HOST ?? "localhost",
    port: Number(process.env.REDIS_PORT ?? 6379),
    maxRetriesPerRequest: null,
});

const pub = new Redis({
    host: process.env.REDIS_HOST ?? "localhost",
    port: Number(process.env.REDIS_PORT ?? 6379),
    maxRetriesPerRequest: null,
});

type SseJobPayload = {
    linkId: string;
    code: string;
    clickId: string;
    clickedAt: string;
};

export const sseWorker = new Worker<SseJobPayload>(
    "sse",
    async (job: Job<SseJobPayload>) => {
        const { code, clickId, clickedAt } = job.data;

        console.log("[SSEWorker] broadcasting click", clickId, "for code", code);

        await pub.publish(
            `link:${code}:clicks`,
            JSON.stringify({
                type: "click",
                clickId,
                clickedAt,
            }),
        );
    },
    { connection },
);
