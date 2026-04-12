import { z } from "zod";
import { LinkState } from "../../../domain/entities/Link";

export const CreateLinkSchema = z.object({
    targetUrl: z.string().url(),
    expiresAt: z.string().datetime().optional(),
    maxClicks: z.number().int().positive().optional(),
    webhookUrl: z.string().url().optional(),
    webhookSecret: z.string().optional(),
});

export const UpdateLinkSchema = z.object({
    targetUrl: z.string().url().optional(),
    expiresAt: z.string().datetime().optional(),
    maxClicks: z.number().int().positive().optional(),
    webhookUrl: z.string().url().optional(),
    webhookSecret: z.string().optional(),
});

export const UpdateLinkStatusSchema = z.object({
    status: z.nativeEnum(LinkState),
});

export const GetLinkStatsQuerySchema = z.object({
    webhookLimit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateLinkDTO = z.infer<typeof CreateLinkSchema>;
export type UpdateLinkDTO = z.infer<typeof UpdateLinkSchema>;
export type UpdateLinkStatusDTO = z.infer<typeof UpdateLinkStatusSchema>;
export type GetLinkStatsQueryDTO = z.infer<typeof GetLinkStatsQuerySchema>;
