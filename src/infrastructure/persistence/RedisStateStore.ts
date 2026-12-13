import type { Redis } from "ioredis";
import type { IStateStore } from "../../domain/services";

export class RedisStateStore implements IStateStore {
    constructor(private readonly redis: Redis) {}

    get(key: string): Promise<string | null> {
        return this.redis.get(key);
    }

    async set(key: string, value: string): Promise<void> {
        await this.redis.set(key, value);
    }
}
