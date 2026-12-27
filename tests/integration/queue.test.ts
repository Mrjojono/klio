/**
 * Mémoire de Redis : les tâches terminées ne doivent pas s'accumuler (panne du 2026-12-27).
 * Base Redis à part (14), vidée par ce test ; mêmes conditions que les autres tests d'intégration.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { BullMQJobQueue, QUEUES } from "../../src/infrastructure/queue/BullMQJobQueue";

const DB = 14;

describe.skipIf(!process.env.TEST_DATABASE_URL)("File de tâches (intégration)", () => {
    let redis: Redis;
    let jobs: BullMQJobQueue;

    beforeAll(async () => {
        redis = new Redis({
            host: process.env.REDIS_HOST ?? "127.0.0.1",
            port: Number(process.env.REDIS_PORT ?? 6379),
            db: DB,
            maxRetriesPerRequest: null,
        });
        const leftovers = (await redis.keys("*")).filter((k) => !k.startsWith("bull:"));
        if (leftovers.length) throw new Error(`Redis database ${DB} is not empty`);
        await redis.flushdb();
        jobs = new BullMQJobQueue(redis);
    });

    afterAll(async () => {
        await jobs?.close();
        await redis?.flushdb();
        redis?.disconnect();
    });

    /** Exécute les tâches de maintenance jusqu'à `count` tâches terminées. */
    async function runJobs(count: number, add: () => Promise<unknown>): Promise<void> {
        let done = 0;
        let finish = () => {};
        const all = new Promise<void>((resolve) => (finish = resolve));
        const worker = new Worker(QUEUES.maintenance, async () => null, { connection: redis.duplicate() });
        worker.on("completed", () => ++done >= count && finish());
        await add();
        await all;
        await worker.close();
    }

    it("une tâche planifiée terminée ne laisse rien derrière elle", async () => {
        const q = jobs.queue(QUEUES.maintenance);
        await runJobs(3, () => q.upsertJobScheduler("tick", { every: 100 }));
        await q.removeJobScheduler("tick");
        expect(await q.getCompletedCount()).toBe(0);
    });

    it("le nettoyage retire l'ancien historique et garde les tâches en attente", async () => {
        // File ouverte sans les valeurs par défaut, comme avant le correctif.
        const legacy = new Queue(QUEUES.maintenance, { connection: redis });
        await runJobs(30, () => legacy.addBulk(Array.from({ length: 30 }, () => ({ name: "maintenance", data: {} }))));
        expect(await legacy.getCompletedCount()).toBe(30);
        await jobs.enqueue("click.process", { clickId: "42", ip: "203.0.113.1" } as never);

        expect(await jobs.reclaim()).toBe(30);
        expect(await legacy.getCompletedCount()).toBe(0);
        expect(await jobs.queue(QUEUES.clicks).getWaitingCount()).toBe(1);
        // File vide : aucune écriture, car un Redis plein la refuserait et arrêterait le nettoyage.
        expect(await redis.exists(`bull:${QUEUES.webhooks}:events`)).toBe(0);
        await legacy.close();
    });
});
