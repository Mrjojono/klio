import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Container } from "../../../container";
import {
    AddTargetsResponse,
    CampaignDetailResponse,
    CampaignPageResponse,
    CampaignResponse,
    CampaignTargetPageResponse,
    LaunchResponse,
} from "../responses";
import { CampaignBody, CampaignTargetsBody, IdParams, PageQuery } from "../schemas";

const tags = ["campaigns"];

function presentCampaign(c: import("../../../domain/entities/Security").PhishingCampaign) {
    return {
        id: c.id,
        name: c.name,
        status: c.status,
        subject: c.subject,
        fromName: c.fromName,
        fromEmail: c.fromEmail,
        trainingUrl: c.trainingUrl,
        anonymized: c.anonymized,
        authorizedBy: c.authorizedBy,
        employeesInformedAt: c.employeesInformedAt,
        createdAt: c.createdAt,
        launchedAt: c.launchedAt,
        endedAt: c.endedAt,
    };
}

/** Exercices de sensibilisation au phishing (autorisés et annoncés aux employés). */
export function campaignRoutes(c: Container): FastifyPluginAsyncZod {
    const admin = c.useCases.campaigns;

    return async (app) => {
        app.post(
            "/campaigns",
            {
                schema: {
                    tags,
                    summary: "Create a campaign (draft)",
                    description:
                        "Requires a named authorization and the date employees were informed. The link leads to a training page: no credentials are ever collected.",
                    body: CampaignBody,
                    response: { 201: CampaignResponse },
                },
            },
            async (req, reply) => reply.code(201).send(presentCampaign(await admin.create(req.body, req.principal))),
        );

        app.get("/campaigns", { schema: { tags, summary: "List campaigns", querystring: PageQuery, response: { 200: CampaignPageResponse } } }, async (req) => {
            const page = await admin.list(req.query, req.principal);
            return { items: page.items.map(presentCampaign), nextCursor: page.nextCursor };
        });

        app.get(
            "/campaigns/:id",
            { schema: { tags, summary: "Campaign and statistics (rates by department)", params: IdParams, response: { 200: CampaignDetailResponse } } },
            async (req) => {
                const { campaign, stats } = await admin.get(req.params.id, req.principal);
                const rate = (n: number) => (stats.sent ? Math.round((n / stats.sent) * 1000) / 10 : 0);
                return {
                    ...presentCampaign(campaign),
                    stats: {
                        ...stats,
                        rates: { opened: rate(stats.opened), clicked: rate(stats.clicked), reported: rate(stats.reported) },
                    },
                };
            },
        );

        app.post(
            "/campaigns/:id/targets",
            { schema: { tags, summary: "Add recipients", params: IdParams, body: CampaignTargetsBody, response: { 200: AddTargetsResponse } } },
            async (req) =>
                admin.addTargets(
                    req.params.id,
                    req.body.targets.map((t) => ({
                        email: t.email,
                        firstName: t.firstName ?? null,
                        department: t.department ?? null,
                    })),
                    req.principal,
                ),
        );

        app.get(
            "/campaigns/:id/targets",
            {
                schema: {
                    tags,
                    summary: "Individual results (refused when the campaign is anonymized)",
                    params: IdParams,
                    querystring: PageQuery,
                    response: { 200: CampaignTargetPageResponse },
                },
            },
            async (req) => {
                const page = await admin.listTargets(req.params.id, req.query, req.principal);
                return {
                    items: page.items.map(({ token: _token, ...t }) => t),
                    nextCursor: page.nextCursor,
                };
            },
        );

        app.post("/campaigns/:id/launch", { schema: { tags, summary: "Send the exercise e-mails", params: IdParams, response: { 200: LaunchResponse } } }, async (req) => admin.launch(req.params.id, req.principal));

        app.post("/campaigns/:id/end", { schema: { tags, summary: "End the campaign", params: IdParams, response: { 200: CampaignResponse } } }, async (req) =>
            presentCampaign(await admin.end(req.params.id, req.principal)),
        );

        app.delete("/campaigns/:id", { schema: { tags, summary: "Delete a campaign and its results", params: IdParams } }, async (req, reply) => {
            await admin.delete(req.params.id, req.principal);
            return reply.code(204).send();
        });
    };
}
