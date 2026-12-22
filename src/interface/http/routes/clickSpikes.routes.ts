import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Container } from "../../../container";
import { ClickAlertSettingsResponse, ClickSpikePageResponse, ClickSpikeResponse } from "../responses";
import { ClickAlertSettingsBody, ClickSpikesQuery, IdParams } from "../schemas";

/** Pics de clics anormaux (ADR-013) : liste, revue, réglage des alertes. */
export function clickSpikeRoutes(c: Container): FastifyPluginAsyncZod {
    const spikes = c.clickSpikes;
    const tags = ["click alerts"];

    return async (app) => {
        app.get(
            "/click-spikes",
            { schema: { tags, summary: "Unusual click activity, newest first (cursor pagination)", querystring: ClickSpikesQuery, response: { 200: ClickSpikePageResponse } } },
            async (req) => spikes.list(req.principal, req.query),
        );

        app.post(
            "/click-spikes/:id/review",
            { schema: { tags, summary: "Mark a click spike as reviewed", params: IdParams, response: { 200: ClickSpikeResponse } } },
            async (req) => spikes.review(req.principal, req.params.id),
        );

        app.get(
            "/workspace/click-alerts",
            { schema: { tags, summary: "When this workspace is alerted about unusual clicks", response: { 200: ClickAlertSettingsResponse } } },
            async (req) => spikes.settings(req.principal),
        );

        app.put(
            "/workspace/click-alerts",
            {
                schema: { tags, summary: "Set the click alerts of this workspace", body: ClickAlertSettingsBody, response: { 200: ClickAlertSettingsResponse } },
                config: { role: "ADMIN" },
            },
            async (req) => spikes.updateSettings(req.principal, req.body),
        );
    };
}
