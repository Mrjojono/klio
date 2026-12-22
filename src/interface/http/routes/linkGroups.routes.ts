import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Container } from "../../../container";
import {
    FolderListResponse,
    FolderResponse,
    MarketingCampaignCompareResponse,
    MarketingCampaignListResponse,
    MarketingCampaignPageResponse,
    MarketingCampaignResponse,
    MarketingCampaignStatsResponse,
} from "../responses";
import {
    CampaignLinksBody,
    CampaignListQuery,
    CampaignStatsQuery,
    CompareQuery,
    FolderBody,
    LinkParams,
    MarketingCampaignBody,
    MarketingCampaignPatch,
} from "../schemas";

const IdParams = z.object({ id: z.uuid() });

/** Dossiers de liens et campagnes marketing (regroupement et comparaison). */
export function linkGroupRoutes(c: Container): FastifyPluginAsyncZod {
    const groups = c.linkGroups;

    return async (app) => {
        // --- Dossiers -------------------------------------------------------------------
        const folderTags = ["folders"];

        app.get("/folders", { schema: { tags: folderTags, summary: "Folders with their link counts", response: { 200: FolderListResponse } } }, async (req) => ({
            items: await groups.listFolders(req.principal),
        }));

        app.post(
            "/folders",
            { schema: { tags: folderTags, summary: "Create a folder", body: FolderBody, response: { 201: FolderResponse } } },
            async (req, reply) => reply.code(201).send(await groups.createFolder(req.principal, req.body.name)),
        );

        app.patch(
            "/folders/:id",
            { schema: { tags: folderTags, summary: "Rename a folder", params: IdParams, body: FolderBody, response: { 200: FolderResponse } } },
            async (req) => groups.renameFolder(req.principal, req.params.id, req.body.name),
        );

        app.delete(
            "/folders/:id",
            { schema: { tags: folderTags, summary: "Delete a folder (its links become unfiled)", params: IdParams } },
            async (req, reply) => {
                await groups.deleteFolder(req.principal, req.params.id);
                return reply.code(204).send();
            },
        );

        // --- Campagnes marketing ----------------------------------------------------------
        const tags = ["marketing campaigns"];

        app.get(
            "/marketing-campaigns",
            { schema: { tags, summary: "Marketing campaigns (cursor pagination)", querystring: CampaignListQuery, response: { 200: MarketingCampaignPageResponse } } },
            async (req) => {
                const { q, ...page } = req.query;
                return groups.listCampaigns(req.principal, { ...page, search: q });
            },
        );

        app.post(
            "/marketing-campaigns",
            { schema: { tags, summary: "Create a marketing campaign", body: MarketingCampaignBody, response: { 201: MarketingCampaignResponse } } },
            async (req, reply) =>
                reply.code(201).send(
                    await groups.createCampaign(req.principal, {
                        name: req.body.name,
                        description: req.body.description ?? null,
                        startsAt: req.body.startsAt ?? null,
                        endsAt: req.body.endsAt ?? null,
                    }),
                ),
        );

        app.get(
            "/marketing-campaigns/compare",
            {
                schema: {
                    tags,
                    summary: "Compare 2 to 5 campaigns over the same period",
                    querystring: CompareQuery,
                    response: { 200: MarketingCampaignCompareResponse },
                },
            },
            async (req) => {
                const { ids, ...period } = req.query;
                return groups.compare(req.principal, ids, period);
            },
        );

        app.get(
            "/marketing-campaigns/:id",
            { schema: { tags, params: IdParams, response: { 200: MarketingCampaignResponse } } },
            async (req) => groups.campaign(req.principal, req.params.id),
        );

        app.patch(
            "/marketing-campaigns/:id",
            { schema: { tags, summary: "Update a campaign", params: IdParams, body: MarketingCampaignPatch, response: { 200: MarketingCampaignResponse } } },
            async (req) => groups.updateCampaign(req.principal, req.params.id, req.body),
        );

        app.delete(
            "/marketing-campaigns/:id",
            { schema: { tags, summary: "Delete a campaign (its links are kept)", params: IdParams } },
            async (req, reply) => {
                await groups.deleteCampaign(req.principal, req.params.id);
                return reply.code(204).send();
            },
        );

        app.post(
            "/marketing-campaigns/:id/links",
            {
                schema: {
                    tags,
                    summary: "Add or remove links (ids or short codes)",
                    params: IdParams,
                    body: CampaignLinksBody,
                    response: { 200: MarketingCampaignResponse },
                },
            },
            async (req) => groups.changeLinks(req.principal, req.params.id, req.body),
        );

        app.get(
            "/marketing-campaigns/:id/stats",
            {
                schema: {
                    tags,
                    summary: "Campaign results: totals, time series, conversions, links ranked by clicks",
                    params: IdParams,
                    querystring: CampaignStatsQuery,
                    response: { 200: MarketingCampaignStatsResponse },
                },
            },
            async (req) => groups.campaignStats(req.principal, req.params.id, req.query),
        );

        app.get(
            "/links/:ref/marketing-campaigns",
            { schema: { tags, summary: "Campaigns a link belongs to", params: LinkParams, response: { 200: MarketingCampaignListResponse } } },
            async (req) => ({ items: await groups.campaignsOfLink(req.principal, req.params.ref) }),
        );
    };
}
