import type { PrismaClient } from "@prisma/client";
import type { WebhookEvent } from "../../domain/entities/WebhookDelivery";
import type { WebhookEndpoint } from "../../domain/entities/WebhookEndpoint";
import type { IWebhookEndpointRepository, NewWebhookEndpoint } from "../../domain/repositories";

const toEndpoint = <T extends { events: string[] }>(row: T) => ({ ...row, events: row.events as WebhookEvent[] });

export class PrismaWebhookEndpointRepository implements IWebhookEndpointRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async list(workspaceId: string): Promise<WebhookEndpoint[]> {
        return (await this.prisma.webhookEndpoint.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } })).map(toEndpoint);
    }

    async findById(id: string): Promise<WebhookEndpoint | null> {
        const row = await this.prisma.webhookEndpoint.findUnique({ where: { id } });
        return row ? toEndpoint(row) : null;
    }

    async subscribed(workspaceId: string, event: WebhookEvent): Promise<WebhookEndpoint[]> {
        return (await this.prisma.webhookEndpoint.findMany({ where: { workspaceId, enabled: true, events: { has: event } } })).map(toEndpoint);
    }

    async create(input: NewWebhookEndpoint): Promise<WebhookEndpoint> {
        return toEndpoint(await this.prisma.webhookEndpoint.create({ data: input }));
    }

    async update(id: string, input: Partial<Pick<WebhookEndpoint, "url" | "events" | "enabled">>): Promise<WebhookEndpoint> {
        return toEndpoint(await this.prisma.webhookEndpoint.update({ where: { id }, data: input }));
    }

    async delete(id: string): Promise<void> {
        await this.prisma.webhookEndpoint.delete({ where: { id } });
    }
}
