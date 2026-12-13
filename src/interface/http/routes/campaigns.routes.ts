import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Container } from "../../../container";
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
                    summary: "Créer une campagne (brouillon)",
                    description:
                        "Exige une autorisation nommée et la date d'information des employés. Le lien mène à une page de formation : aucun identifiant n'est jamais collecté.",
                    body: CampaignBody,
                },
            },
            async (req, reply) => reply.code(201).send(presentCampaign(await admin.create(req.body))),
        );

        app.get("/campaigns", { schema: { tags, querystring: PageQuery } }, async (req) => {
            const page = await admin.list(req.query);
            return { items: page.items.map(presentCampaign), nextCursor: page.nextCursor };
        });

        app.get(
            "/campaigns/:id",
            { schema: { tags, summary: "Campagne et statistiques (taux par service)", params: IdParams } },
            async (req) => {
                const { campaign, stats } = await admin.get(req.params.id);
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
            { schema: { tags, summary: "Ajouter des destinataires", params: IdParams, body: CampaignTargetsBody } },
            async (req) =>
                admin.addTargets(
                    req.params.id,
                    req.body.targets.map((t) => ({
                        email: t.email,
                        firstName: t.firstName ?? null,
                        department: t.department ?? null,
                    })),
                ),
        );

        app.get(
            "/campaigns/:id/targets",
            {
                schema: {
                    tags,
                    summary: "Résultats individuels (refusé si la campagne est anonymisée)",
                    params: IdParams,
                    querystring: PageQuery,
                },
            },
            async (req) => {
                const page = await admin.listTargets(req.params.id, req.query);
                return {
                    items: page.items.map(({ token: _token, ...t }) => t),
                    nextCursor: page.nextCursor,
                };
            },
        );

        app.post("/campaigns/:id/launch", { schema: { tags, params: IdParams } }, async (req) => admin.launch(req.params.id));

        app.post("/campaigns/:id/end", { schema: { tags, params: IdParams } }, async (req) =>
            presentCampaign(await admin.end(req.params.id)),
        );

        app.delete("/campaigns/:id", { schema: { tags, params: IdParams } }, async (req, reply) => {
            await admin.delete(req.params.id);
            return reply.code(204).send();
        });
    };
}
