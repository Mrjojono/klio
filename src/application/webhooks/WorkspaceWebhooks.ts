import { roleAtLeast, type Principal } from "../../domain/entities/Account";
import type { WebhookDelivery, WebhookEvent } from "../../domain/entities/WebhookDelivery";
import { MAX_ENDPOINTS_PER_WORKSPACE, type WebhookEndpoint } from "../../domain/entities/WebhookEndpoint";
import { BusinessRuleError, ForbiddenError, NotFoundError } from "../../domain/errors";
import type { IWebhookEndpointRepository } from "../../domain/repositories";
import type { IWebhookUrlPolicy } from "../../domain/services";
import type { AuditLog } from "../audit/AuditLog";
import { generateWebhookSecret } from "../links/CreateLink";
import type { WebhookEmitter } from "./WebhookEmitter";

type Input = { url: string; events: WebhookEvent[]; enabled: boolean };

/** Adresses de webhook du workspace (ADR-020), réservées aux administrateurs. */
export class WorkspaceWebhooks {
    constructor(
        private readonly endpoints: IWebhookEndpointRepository,
        private readonly policy: IWebhookUrlPolicy,
        private readonly emitter: WebhookEmitter,
        private readonly audit: AuditLog,
    ) {}

    async list(p: Principal): Promise<WebhookEndpoint[]> {
        this.requireAdmin(p);
        return this.endpoints.list(p.workspaceId);
    }

    /** Le secret généré n'est rendu qu'ici. */
    async create(p: Principal, input: Input): Promise<WebhookEndpoint> {
        this.requireAdmin(p);
        await this.policy.assertAllowed(input.url);
        if ((await this.endpoints.list(p.workspaceId)).length >= MAX_ENDPOINTS_PER_WORKSPACE) {
            throw new BusinessRuleError("TOO_MANY_WEBHOOKS", `A workspace has at most ${MAX_ENDPOINTS_PER_WORKSPACE} webhooks`);
        }
        const created = await this.endpoints.create({ ...input, workspaceId: p.workspaceId, secret: generateWebhookSecret() });
        await this.record(p, "created", created);
        return created;
    }

    async update(p: Principal, id: string, input: Partial<Input>): Promise<WebhookEndpoint> {
        await this.find(p, id);
        if (input.url) await this.policy.assertAllowed(input.url);
        const updated = await this.endpoints.update(id, input);
        await this.record(p, "updated", updated);
        return updated;
    }

    async remove(p: Principal, id: string): Promise<void> {
        const endpoint = await this.find(p, id);
        await this.endpoints.delete(id);
        await this.record(p, "deleted", endpoint);
    }

    async test(p: Principal, id: string): Promise<WebhookDelivery> {
        const endpoint = await this.find(p, id);
        if (!endpoint.enabled) throw new BusinessRuleError("WEBHOOK_DISABLED", "Turn this webhook on before testing it");
        return this.emitter.testEndpoint(endpoint);
    }

    private requireAdmin(p: Principal): void {
        if (!roleAtLeast(p.role, "ADMIN")) throw new ForbiddenError("Only admins manage workspace webhooks");
    }

    /** Celle d'un autre workspace est introuvable. */
    private async find(p: Principal, id: string): Promise<WebhookEndpoint> {
        this.requireAdmin(p);
        const endpoint = await this.endpoints.findById(id);
        if (!endpoint || endpoint.workspaceId !== p.workspaceId) throw new NotFoundError("Webhook");
        return endpoint;
    }

    /** Sans l'adresse : elle peut contenir un jeton. */
    private async record(p: Principal, change: string, e: WebhookEndpoint): Promise<void> {
        await this.audit.record(
            "webhook.changed",
            { type: "workspace", id: p.workspaceId, workspaceId: p.workspaceId },
            { change, endpointId: e.id, events: e.events, enabled: e.enabled, byUserId: p.userId, byApiKeyId: p.apiKeyId },
        );
    }
}
