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

/**
 * Valeurs par défaut de chaque file. Elles couvrent surtout les tâches planifiées, qui ne
 * passent pas par ROUTES : sans elles, BullMQ garde chaque exécution pour toujours et finit
 * par remplir Redis (panne du 2026-12-27, 25 Mo atteints en douze jours).
 */
const QUEUE_DEFAULTS = {
    defaultJobOptions: { removeOnComplete: true, removeOnFail: 100 } satisfies JobsOptions,
    streams: { events: { maxLen: 1_000 } },
};

/** Un échec reste consultable une semaine. */
const FAILED_KEPT_MS = 7 * 24 * 3_600_000;

export class BullMQJobQueue implements IJobQueue {
    private readonly queues = new Map<QueueName, Queue>();

    constructor(private readonly connection: ConnectionOptions) {}

    queue(name: QueueName): Queue {
        let q = this.queues.get(name);
        if (!q) {
            q = new Queue(name, { connection: this.connection, ...QUEUE_DEFAULTS });
            this.queues.set(name, q);
        }
        return q;
    }

    async enqueue<K extends JobName>(name: K, payload: JobMap[K]): Promise<void> {
        const route = ROUTES[name];
        await this.queue(route.queue).add(name, payload, route.options(payload as never));
    }

    /**
     * Efface l'historique des tâches terminées ; les tâches en attente ne sont pas touchées.
     * L'ordre compte sur un Redis plein, qui refuse toute écriture tant que rien n'est libéré :
     * raccourcir les journaux, puis supprimer les tâches réussies, puis les vieux échecs. Une
     * file vide est sautée, car BullMQ écrit un événement même sans rien supprimer.
     */
    async reclaim(): Promise<number> {
        const queues = Object.values(QUEUES).map((name) => this.queue(name));
        let removed = 0;
        for (const q of queues) await q.trimEvents(QUEUE_DEFAULTS.streams.events.maxLen);
        for (const q of queues) {
            if (await q.getCompletedCount()) removed += (await q.clean(0, 0, "completed")).length;
        }
        for (const q of queues) {
            if (await q.getFailedCount()) removed += (await q.clean(FAILED_KEPT_MS, 0, "failed")).length;
        }
        return removed;
    }

    async close(): Promise<void> {
        await Promise.all([...this.queues.values()].map((q) => q.close()));
    }
}
