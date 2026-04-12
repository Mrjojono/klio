import "./infrastructure/queue/workers/GeolocWorker";
import "./infrastructure/queue/workers/WebhookWorker";
import "./infrastructure/queue/workers/ExpirationWorker";
import "./infrastructure/queue/workers/SSEWorker";
import { enqueueExpirationJob } from "./infrastructure/queue/jobs/expiration.job";

async function main() {
    console.log("Workers started");
    await enqueueExpirationJob();
}

main().catch((err) => {
    console.error("Error starting workers", err);
    process.exit(1);
});
