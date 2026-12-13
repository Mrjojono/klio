import type { Redis } from "ioredis";
import type { ClickRealtimeEvent, IEventBus, Logger } from "../../domain/services";

/**
 * Pub/sub Redis : les workers publient, chaque instance de l'API relaie aux
 * clients SSE connectés. Une seule connexion d'abonnement par processus.
 */
export class RedisEventBus implements IEventBus {
    private readonly handlers = new Map<string, Set<(event: ClickRealtimeEvent) => void>>();

    constructor(
        private readonly publisher: Redis,
        private readonly subscriber: Redis,
        private readonly logger: Logger,
    ) {
        subscriber.on("message", (channel: string, message: string) => {
            const handlers = this.handlers.get(channel);
            if (!handlers) return;
            let event: ClickRealtimeEvent;
            try {
                event = JSON.parse(message);
            } catch (err) {
                this.logger.warn({ err, channel }, "invalid realtime message");
                return;
            }
            for (const handler of handlers) handler(event);
        });
    }

    async publish(channel: string, event: ClickRealtimeEvent): Promise<void> {
        await this.publisher.publish(channel, JSON.stringify(event));
    }

    async subscribe(
        channel: string,
        handler: (event: ClickRealtimeEvent) => void,
    ): Promise<() => Promise<void>> {
        let set = this.handlers.get(channel);
        if (!set) {
            set = new Set();
            this.handlers.set(channel, set);
            await this.subscriber.subscribe(channel);
        }
        set.add(handler);

        return async () => {
            const current = this.handlers.get(channel);
            if (!current) return;
            current.delete(handler);
            if (current.size === 0) {
                this.handlers.delete(channel);
                await this.subscriber.unsubscribe(channel);
            }
        };
    }
}
