export type JobName = "geoloc" | "webhook" | "sse";

export interface IJobQueue {
    enqueue<T extends object>(queue: JobName, payload: T): Promise<void>;
}