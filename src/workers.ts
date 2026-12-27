import "dotenv/config";
import { Worker, type Job } from "bullmq";
import { loadEnv } from "./config/env";
import { createContainer } from "./container";
import type { JobMap } from "./domain/services";
import { startTracing, withSpan } from "./infrastructure/observability/tracing";
import { QUEUES } from "./infrastructure/queue/BullMQJobQueue";

const env = loadEnv();
const tracing = startTracing({
    enabled: Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT),
    serviceName: env.OTEL_SERVICE_NAME ? `${env.OTEL_SERVICE_NAME}-workers` : "klio-workers",
});
const c = await createContainer(env);
const log = c.logger.child({ component: "workers" });
const connection = c.redis;

/** Un span par tâche, sans ses données. */
const traced =
    <J extends Job>(queue: string, run: (job: J) => unknown) =>
    (job: J) =>
        withSpan(`job ${queue}/${job.name}`, { "messaging.destination.name": queue, "job.attempt": job.attemptsMade + 1 }, async () => run(job));

const workers = [
    new Worker<JobMap["click.process"]>(
        QUEUES.clicks,
        traced(QUEUES.clicks, (job) => c.useCases.processClick.execute(job.data)),
        { connection, concurrency: 20 },
    ),

    new Worker<JobMap["webhook.deliver"]>(
        QUEUES.webhooks,
        traced(QUEUES.webhooks, async (job: Job<JobMap["webhook.deliver"]>) => {
            const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
            const outcome = await c.useCases.deliverWebhook.execute({
                deliveryId: job.data.deliveryId,
                finalAttempt,
            });
            // Une exception fait réessayer BullMQ selon le backoff configuré.
            c.metrics.webhookDeliveries.inc({ outcome });
            if (outcome === "retry") throw new Error("webhook delivery failed, will retry");
            return outcome;
        }),
        { connection, concurrency: 10 },
    ),

    new Worker(
        QUEUES.maintenance,
        traced(QUEUES.maintenance, (job: Job) => {
            if (job.name === "analytics.rollup") return c.useCases.rollupClicks.execute();
            if (job.name === "analytics.spikes") return c.useCases.detectClickSpikes.execute();
            if (job.name === "reports.send") return c.useCases.sendDueReports.execute();
            return c.useCases.runMaintenance.execute();
        }),
        { connection },
    ),

    // Concurrence 1 : deux lots d'ancrage ne tournent jamais en même temps.
    new Worker(QUEUES.anchors, traced(QUEUES.anchors, () => c.useCases.runAnchoring.execute()), { connection, concurrency: 1 }),

    new Worker(
        QUEUES.security,
        traced(QUEUES.security, async (job: Job) => {
            switch (job.name) {
                case "link.scan": {
                    const data = job.data as JobMap["link.scan"];
                    const result = await c.useCases.scanLink.execute(data.linkId, data.reason);
                    return { blocked: result.blocked, riskScore: result.riskScore };
                }
                case "security.alert":
                    return c.useCases.deliverSecurityAlert.execute(job.data as JobMap["security.alert"]);
                case "feeds.sync":
                    return c.useCases.syncThreatFeeds();
                case "registry.watch":
                    return c.useCases.watchRegistry?.execute() ?? null;
                default:
                    throw new Error(`unknown security job ${job.name}`);
            }
        }),
        { connection, concurrency: 5 },
    ),

    // Débit limité : un serveur SMTP refuse les rafales (et elles ressemblent à du spam).
    new Worker(
        QUEUES.mail,
        traced(QUEUES.mail, async (job: Job) => {
            switch (job.name) {
                case "mail.check": {
                    const data = job.data as JobMap["mail.check"];
                    const result = await c.useCases.checkMail.execute(Buffer.from(data.raw, "latin1"));
                    return { urls: result.scans.length, replied: result.replied, simulations: result.reportedSimulations };
                }
                case "campaign.send": {
                    const data = job.data as JobMap["campaign.send"];
                    const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
                    return c.useCases.sendCampaignEmail.execute(data.targetId, finalAttempt);
                }
                default:
                    throw new Error(`unknown mail job ${job.name}`);
            }
        }),
        { connection, concurrency: 2, limiter: { max: env.MAIL_RATE_PER_MINUTE, duration: 60_000 } },
    ),
];

for (const worker of workers) {
    worker.on("failed", (job, err) => log.warn({ queue: worker.name, jobId: job?.id, err: err.message }, "job failed"));
    worker.on("error", (err) => log.error({ queue: worker.name, err }, "worker error"));
}

// Avant de planifier : sur un Redis plein, planifier échouerait.
try {
    const jobs = await c.bullmq!.reclaim();
    if (jobs > 0) log.info({ jobs }, "finished jobs removed from Redis");
} catch (err) {
    log.error({ err }, "finished jobs not removed from Redis");
}

// Planification idempotente : redémarrer les workers ne duplique pas les tâches.
await c.bullmq!.queue(QUEUES.maintenance).upsertJobScheduler("maintenance", { every: 60_000 });
// Agrégats quotidiens des clics (longues périodes d'analytics) : jour en cours et veille.
await c.bullmq!.queue(QUEUES.maintenance).upsertJobScheduler(
    "analytics-rollup",
    { every: env.ANALYTICS_ROLLUP_MINUTES * 60_000 },
    { name: "analytics.rollup", data: {} },
);
// Rapports par e-mail arrivés à échéance.
await c.bullmq!.queue(QUEUES.maintenance).upsertJobScheduler("reports", { every: 5 * 60_000 }, { name: "reports.send", data: {} });
// Pics de clics : fenêtre glissante de dix minutes, relue toutes les deux minutes.
await c.bullmq!.queue(QUEUES.maintenance).upsertJobScheduler(
    "click-spikes",
    { every: 2 * 60_000 },
    { name: "analytics.spikes", data: {} },
);
await c.bullmq!.queue(QUEUES.anchors).upsertJobScheduler(
    "anchoring",
    { pattern: env.ANCHOR_CRON },
    { name: "anchor.run", data: { trigger: "schedule" } },
);

if (c.feeds.length) {
    await c.bullmq!.queue(QUEUES.security).upsertJobScheduler(
        "threat-feeds",
        { every: env.THREAT_FEED_REFRESH_MINUTES * 60_000 },
        { name: "feeds.sync", data: { trigger: "schedule" } },
    );
    // Le planificateur lance aussi une première synchronisation immédiate.
}

if (c.useCases.watchRegistry && env.REGISTRY_WATCH_MINUTES > 0) {
    await c.bullmq!.queue(QUEUES.security).upsertJobScheduler(
        "registry-watch",
        { every: env.REGISTRY_WATCH_MINUTES * 60_000 },
        { name: "registry.watch", data: { trigger: "schedule" } },
    );
} else {
    await c.bullmq!.queue(QUEUES.security).removeJobScheduler("registry-watch");
}

log.info(
    {
        anchorCron: env.ANCHOR_CRON,
        onChain: env.anchoringOnChain,
        geo: env.GEO_PROVIDER,
        feeds: c.feeds.map((f) => f.name),
        clickProtection: env.CLICK_PROTECTION,
    },
    "workers started",
);

// Métriques des workers (livraisons de webhooks…), protégées par le même jeton que l'API.
const metricsServer =
    env.WORKERS_METRICS_PORT && env.METRICS_TOKEN
        ? Bun.serve({
              port: env.WORKERS_METRICS_PORT,
              fetch(req) {
                  const url = new URL(req.url);
                  if (url.pathname !== "/metrics") return new Response("Not found", { status: 404 });
                  if (req.headers.get("authorization") !== `Bearer ${env.METRICS_TOKEN}`) return new Response("Unauthorized", { status: 401 });
                  return new Response(c.metrics.render(), { headers: { "content-type": "text/plain; version=0.0.4" } });
              },
          })
        : null;

async function shutdown(signal: string) {
    log.info({ signal }, "shutting down workers");
    metricsServer?.stop();
    await Promise.all(workers.map((w) => w.close()));
    await c.close();
    await tracing.shutdown();
    process.exit(0);
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
