import { Worker, Job } from "bullmq";
import IORedis from "ioredis";
import { PrismaClient } from "@prisma/client";
import type { GeolocJobPayload } from "../jobs/geoloc.job";

const connection = new IORedis({
    host: process.env.REDIS_HOST ?? "localhost",
    port: Number(process.env.REDIS_PORT ?? 6379),
    maxRetriesPerRequest: null,
});

const prisma = new PrismaClient();

async function geolocIp(ip: string): Promise<{ country: string | null; city: string | null }> {
    try {
 
        const url = `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,city`;
        const res = await fetch(url);
        if (!res.ok) {
            return { country: null, city: null };
        }

        const data: any = await res.json();
        if (data.status !== "success") {
            return { country: null, city: null };
        }

        return {
            country: data.country ?? null,
            city: data.city ?? null,
        };
    } catch (e) {
        console.error("[GeolocWorker] geoloc failed:", e);
        return { country: null, city: null };
    }
}

export const geolocWorker = new Worker<GeolocJobPayload>(
    "geoloc",
    async (job: Job<GeolocJobPayload>) => {
        const { clickId, ip } = job.data;

        console.log("[GeolocWorker] processing clickId:", clickId, "ip:", ip);

        const { country, city } = await geolocIp(ip);

        await prisma.clickEvent.update({
            where: { id: clickId },
            data: {
                country,
                city,
            },
        });

        console.log("[GeolocWorker] updated clickEvent", clickId, "with", country, city);
    },
    { connection },
);
