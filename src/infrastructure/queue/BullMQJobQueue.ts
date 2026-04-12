import type { IJobQueue, JobName } from "../../domain/services/IJobQueue";
import { geolocQueue, webhookQueue, sseQueue } from "./queue";

export class BullMQJobQueue implements IJobQueue {
    async enqueue<T extends object>(queue: JobName, payload: T): Promise<void> {
        switch (queue) {
            case "geoloc":
                await geolocQueue.add("geoloc", payload, {
                    attempts: 3,
                    backoff: { type: "exponential", delay: 10_000 },
                    removeOnComplete: true,
                    removeOnFail: false,
                });
                break;

            case "webhook":
                await webhookQueue.add("webhook", payload, {
                    attempts: 5,
                    backoff: { type: "exponential", delay: 30_000 },
                    removeOnComplete: true,
                    removeOnFail: false,
                });
                break;

            case "sse":
                await sseQueue.add("sse", payload, {
                    attempts: 1,
                    removeOnComplete: true,
                    removeOnFail: true,
                });
                break;

            default:
                throw new Error(`Unknown queue: ${queue}`);
        }
    }
}