import "dotenv/config";
import { loadEnv } from "./config/env";
import { createContainer } from "./container";
import { buildApp } from "./interface/http/app";

const env = loadEnv();
const container = await createContainer(env);
const app = await buildApp(container);

async function shutdown(signal: string) {
    app.log.info({ signal }, "shutting down");
    await app.close();
    await container.close();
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
