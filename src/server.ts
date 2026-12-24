import "dotenv/config";
import { loadEnv } from "./config/env";
import { createContainer } from "./container";
import { startTracing } from "./infrastructure/observability/tracing";
import { buildApp } from "./interface/http/app";

const env = loadEnv();
const tracing = startTracing({ enabled: Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT), serviceName: env.OTEL_SERVICE_NAME ?? "klio-api" });
const container = await createContainer(env);
const app = await buildApp(container);

async function shutdown(signal: string) {
    app.log.info({ signal }, "shutting down");
    await app.close();
    await container.close();
    await tracing.shutdown();
    process.exit(0);
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
    await app.listen({ port: env.PORT, host: env.HOST });
} catch (err) {
    app.log.error({ err }, "failed to start");
    await container.close();
    process.exit(1);
}
