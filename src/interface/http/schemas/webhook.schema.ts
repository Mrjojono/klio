import { z } from "zod";

export const ConfigureWebhookSchema = z.object({
    webhookUrl: z.string().url(),
    webhookSecret: z.string().min(1),
});

export const WebhookDeliveriesQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type ConfigureWebhookDTO = z.infer<typeof ConfigureWebhookSchema>;
export type WebhookDeliveriesQueryDTO = z.infer<typeof WebhookDeliveriesQuerySchema>;
