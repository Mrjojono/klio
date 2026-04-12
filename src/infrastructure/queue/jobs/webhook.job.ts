import { webhookQueue } from "../queue";

export type WebhookJobPayload = {
    linkId: string;
    clickId: string;
};

export async function enqueueWebhookJob(
    payload: WebhookJobPayload,
): Promise<void> {
    await webhookQueue.add("webhook", payload, {
        attempts: 5,
        backoff: {
            type: "exponential",
            delay: 30_000, // 30s, 60s, 120s, ...
        },
        removeOnComplete: true,
        removeOnFail: false,
    });
}