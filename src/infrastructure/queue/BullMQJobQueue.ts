import { Queue, type ConnectionOptions, type JobsOptions } from "bullmq";
import type { IJobQueue, JobMap, JobName } from "../../domain/services";

export const QUEUES = {
    clicks: "clicks",
    webhooks: "webhooks",
    maintenance: "maintenance",
    anchors: "anchors",
    security: "security",
    mail: "mail",
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

type Route = { queue: QueueName; options: (payload: never) => JobsOptions };

const ROUTES: { [K in JobName]: Route } = {
    "click.process": {
        queue: QUEUES.clicks,
        // jobId : la maintenance peut relancer un clic sans créer de doublon en file.
        options: (p: JobMap["click.process"]) => ({
            jobId: `click-${p.clickId}`,
            attempts: 5,
            backoff: { type: "exponential", delay: 5_000 },
            removeOnComplete: true,
            removeOnFail: 1_000,
        }),
    },
    "webhook.deliver": {
        queue: QUEUES.webhooks,
        // 8 tentatives : ~30 s, 1 min, 2 min… jusqu'à ~1 h entre les dernières.
        options: () => ({
            attempts: 8,
            backoff: { type: "exponential", delay: 30_000 },
            removeOnComplete: true,
            removeOnFail: 1_000,
        }),
    },
    "anchor.run": {
        queue: QUEUES.anchors,
        options: () => ({ attempts: 1, removeOnComplete: 100, removeOnFail: 100 }),
    },
    "link.scan": {
        queue: QUEUES.security,
        // Un seul scan en file par lien : les signalements en rafale ne multiplient pas les analyses.
        options: (p: JobMap["link.scan"]) => ({
            jobId: `scan-${p.linkId}`,
            attempts: 3,
            backoff: { type: "exponential", delay: 30_000 },
            removeOnComplete: true,
            removeOnFail: 1_000,
        }),
    },
    "security.alert": {
        queue: QUEUES.security,
        options: () => ({
            attempts: 8,
            backoff: { type: "exponential", delay: 30_000 },
            removeOnComplete: true,
            removeOnFail: 1_000,
        }),
    },
    "feeds.sync": {
        queue: QUEUES.security,
        options: () => ({ attempts: 2, backoff: { type: "fixed", delay: 60_000 }, removeOnComplete: 20, removeOnFail: 50 }),
    },
    "registry.watch": {
        queue: QUEUES.security,
        options: () => ({ attempts: 2, backoff: { type: "fixed", delay: 30_000 }, removeOnComplete: 20, removeOnFail: 50 }),
    },
    "mail.check": {
        queue: QUEUES.mail,
        options: () => ({ attempts: 3, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: true, removeOnFail: 200 }),
    },
    "campaign.send": {
        queue: QUEUES.mail,
        options: (p: JobMap["campaign.send"]) => ({
            jobId: `campaign-send-${p.targetId}`,
            attempts: 5,
            backoff: { type: "exponential", delay: 60_000 },
            removeOnComplete: true,
            removeOnFail: 1_000,
        }),
    },
};

export class BullMQJobQueue implements IJobQueue {
    private readonly queues = new Map<QueueName, Queue>();

    constructor(private readonly connection: ConnectionOptions) {}

    queue(name: QueueName): Queue {
        let q = this.queues.get(name);
        if (!q) {
            q = new Queue(name, { connection: this.connection });
            this.queues.set(name, q);
        }
        return q;
    }

    async enqueue<K extends JobName>(name: K, payload: JobMap[K]): Promise<void> {
        const route = ROUTES[name];
        await this.queue(route.queue).add(name, payload, route.options(payload as never));
    }

    async close(): Promise<void> {
        await Promise.all([...this.queues.values()].map((q) => q.close()));
    }
}
