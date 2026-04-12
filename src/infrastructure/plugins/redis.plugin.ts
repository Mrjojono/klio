import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import Redis from "ioredis";
import type { Redis as RedisType } from "ioredis";

declare module "fastify" {
    interface FastifyInstance {
        redis: RedisType;
    }
}

export const redisPlugin = fp(async (app: FastifyInstance) => {
    const redis = new Redis({
        host: process.env.REDIS_HOST ?? "localhost",
        port: Number(process.env.REDIS_PORT ?? 6379),
    });

    app.decorate("redis", redis);

    app.addHook("onClose", async () => {
        await redis.quit();
    });
});