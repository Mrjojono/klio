import { geolocQueue } from "../queue";

export type GeolocJobPayload = {
    clickId: string;
    ip: string;
};

export async function enqueueGeolocJob(payload: GeolocJobPayload): Promise<void> {
    await geolocQueue.add("geoloc", payload, {
        attempts: 3,
        backoff: {
            type: "exponential",
            delay: 10_000, // 10s, 20s, 40s...
        },
        removeOnComplete: true,
        removeOnFail: false,
    });
}