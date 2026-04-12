import { Queue } from "bullmq";
import IORedis from "ioredis";

const connection = new IORedis({
    host: process.env.REDIS_HOST ?? "localhost",
    port: Number(process.env.REDIS_PORT ?? 6379),
    maxRetriesPerRequest: null,
});

export const geolocQueue = new Queue("geoloc", { connection });
export const webhookQueue = new Queue("webhook", { connection });
export const expirationQueue = new Queue("expiration", { connection });
export const sseQueue = new Queue("sse", { connection });
