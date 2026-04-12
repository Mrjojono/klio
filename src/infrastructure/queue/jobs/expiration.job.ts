import { expirationQueue } from "../queue";

export type ExpirationJobPayload = Record<string, never>;

export async function enqueueExpirationJob(): Promise<void> {
    await expirationQueue.add(
        "expiration",
        {},
        {
            // job répétitif toutes les minutes
            repeat: {
                pattern: "*/1 * * * *",
            },
            removeOnComplete: true,
            removeOnFail: false,
        },
    );
}