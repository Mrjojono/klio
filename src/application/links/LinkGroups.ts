import type { Scope } from "../../domain/entities/Account";
import type { IClickAnalytics, Interval } from "../../domain/analytics";
import type { LinkFolder, MarketingCampaign } from "../../domain/entities/LinkGroups";
import { BusinessRuleError, NotFoundError } from "../../domain/errors";
import type {
    ILinkFolderRepository,
    ILinkRepository,
    IMarketingCampaignRepository,
    MarketingCampaignInput,
    PageQuery,
} from "../../domain/repositories";
import { fillGaps, resolveRange } from "../stats/GetLinkStats";
import { resolveLink } from "./resolveLink";

export type StatsPeriod = { from?: Date; to?: Date; interval?: Interval; includeBots?: boolean; tz?: string };

/** Nombre de liens ajoutés ou retirés d'une campagne en une requête. */
const MAX_LINKS_PER_CHANGE = 500;
/** Campagnes comparées côte à côte. */
export const MAX_COMPARED = 5;

/**
 * Dossiers (classement) et campagnes marketing (comparaison) d'un workspace. Tout accès
 * vérifie que l'objet appartient au workspace de la requête.
 */
export class LinkGroups {
    constructor(
        private readonly folders: ILinkFolderRepository,
        private readonly campaigns: IMarketingCampaignRepository,
        private readonly links: ILinkRepository,
        private readonly analytics: IClickAnalytics,
    ) {}

    // --- Dossiers ---------------------------------------------------------------------

    listFolders(scope: Scope) {
        return this.folders.list(scope.workspaceId);
    }

    async folder(scope: Scope, id: string): Promise<LinkFolder> {
        const folder = await this.folders.findById(id);
        if (!folder || folder.workspaceId !== scope.workspaceId) throw new NotFoundError("folder");
        return folder;
    }

    createFolder(scope: Scope, name: string) {
        return this.folders.create(scope.workspaceId, name.trim());
    }

    async renameFolder(scope: Scope, id: string, name: string) {
        await this.folder(scope, id);
        return this.folders.rename(id, name.trim());
    }

    async deleteFolder(scope: Scope, id: string) {
        await this.folder(scope, id);
        await this.folders.delete(id);
    }

    // --- Campagnes marketing ------------------------------------------------------------

    listCampaigns(scope: Scope, query: PageQuery & { search?: string }) {
        return this.campaigns.list({ ...query, workspaceId: scope.workspaceId });
    }

    async campaign(scope: Scope, id: string) {
        const campaign = await this.campaigns.findById(id);
        if (!campaign || campaign.workspaceId !== scope.workspaceId) throw new NotFoundError("campaign");
        return campaign;
    }

    createCampaign(scope: Scope, input: MarketingCampaignInput) {
        checkDates(input);
        return this.campaigns.create(scope.workspaceId, { ...input, name: input.name.trim() });
    }

    async updateCampaign(scope: Scope, id: string, input: Partial<MarketingCampaignInput>) {
        const current = await this.campaign(scope, id);
        checkDates({ startsAt: input.startsAt !== undefined ? input.startsAt : current.startsAt, endsAt: input.endsAt !== undefined ? input.endsAt : current.endsAt });
        await this.campaigns.update(id, { ...input, name: input.name?.trim() });
        return this.campaign(scope, id);
    }

    async deleteCampaign(scope: Scope, id: string) {
        await this.campaign(scope, id);
        await this.campaigns.delete(id);
    }

    /** Ajoute ou retire des liens (id ou code court) ; les liens doivent être du workspace. */
    async changeLinks(scope: Scope, id: string, change: { add?: string[]; remove?: string[] }) {
        await this.campaign(scope, id);
        const add = change.add ?? [];
        const remove = change.remove ?? [];
        if (add.length + remove.length > MAX_LINKS_PER_CHANGE) {
            throw new BusinessRuleError("TOO_MANY_LINKS", `At most ${MAX_LINKS_PER_CHANGE} links per request`);
        }
        const ids = async (refs: string[]) => Promise.all(refs.map(async (ref) => (await resolveLink(this.links, ref, scope)).id));
        if (add.length) await this.campaigns.addLinks(id, await ids(add));
        if (remove.length) await this.campaigns.removeLinks(id, await ids(remove));
        return this.campaign(scope, id);
    }

    async campaignsOfLink(scope: Scope, ref: string) {
        const link = await resolveLink(this.links, ref, scope);
        return this.campaigns.forLink(link.id);
    }

    /** Résultats d'une campagne : totaux, courbe, conversions et liens classés par clics. */
    async campaignStats(scope: Scope, id: string, period: StatsPeriod, now = new Date()) {
        const campaign = await this.campaign(scope, id);
        const { range, interval } = this.period(campaign, period, now);
        const s = { workspaceId: scope.workspaceId, campaignId: id };
        const [summary, series, conversions, links] = await Promise.all([
            this.analytics.summary(s, range),
            this.analytics.timeseries(s, range, interval),
            this.analytics.conversions(s, range),
            this.analytics.topLinks(s, range, 50),
        ]);
        const timeZone = this.analytics.seriesZone(s, range, interval);
        return {
            campaign,
            range: { ...range, interval, timeZone },
            summary,
            timeseries: fillGaps(series, range.from, range.to, interval, timeZone),
            conversions: conversionTotals(conversions, summary.uniqueVisitors),
            links,
        };
    }

    /** Comparaison côte à côte, sur une même période (par défaut : la plus large des campagnes). */
    async compare(scope: Scope, ids: string[], period: StatsPeriod, now = new Date()) {
        const unique = [...new Set(ids)];
        if (unique.length < 2 || unique.length > MAX_COMPARED) {
            throw new BusinessRuleError("INVALID_COMPARISON", `Compare 2 to ${MAX_COMPARED} campaigns`);
        }
        const campaigns = await Promise.all(unique.map((id) => this.campaign(scope, id)));
        const from = period.from ?? new Date(Math.min(...campaigns.map((c) => (c.startsAt ?? c.createdAt).getTime())));
        const to = period.to ?? new Date(Math.min(now.getTime(), Math.max(...campaigns.map((c) => (c.endsAt ?? now).getTime()))));
        const r = resolveRange(from, to > from ? to : now, period.interval);
        const range = { from: r.from, to: r.to, includeBots: period.includeBots ?? false, timeZone: period.tz };
        // Même période et mêmes filtres pour toutes : un seul fuseau.
        const timeZone = this.analytics.seriesZone({ workspaceId: scope.workspaceId }, range, r.interval);
        const items = await Promise.all(
            campaigns.map(async (campaign) => {
                const s = { workspaceId: scope.workspaceId, campaignId: campaign.id };
                const [summary, series, conversions] = await Promise.all([
                    this.analytics.summary(s, range),
                    this.analytics.timeseries(s, range, r.interval),
                    this.analytics.conversions(s, range),
                ]);
                return {
                    campaign,
                    summary,
                    timeseries: fillGaps(series, range.from, range.to, r.interval, timeZone),
                    conversions: conversionTotals(conversions, summary.uniqueVisitors),
                };
            }),
        );
        return { range: { ...range, interval: r.interval, timeZone }, items };
    }

    private period(campaign: MarketingCampaign, period: StatsPeriod, now: Date) {
        const from = period.from ?? campaign.startsAt ?? campaign.createdAt;
        let to = period.to ?? (campaign.endsAt && campaign.endsAt < now ? campaign.endsAt : now);
        if (to <= from) to = new Date(from.getTime() + 3_600_000);
        const r = resolveRange(from, to, period.interval);
        return { range: { from: r.from, to: r.to, includeBots: period.includeBots ?? false, timeZone: period.tz }, interval: r.interval };
    }
}

function checkDates(input: { startsAt?: Date | null; endsAt?: Date | null }) {
    if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) {
        throw new BusinessRuleError("INVALID_DATES", "endsAt must be after startsAt");
    }
}

function conversionTotals(rows: { type: string; count: number; currency: string | null; amount: number }[], visitors: number) {
    const leads = rows.filter((c) => c.type === "LEAD").reduce((n, c) => n + c.count, 0);
    const sales = rows.filter((c) => c.type === "SALE").reduce((n, c) => n + c.count, 0);
    return { totals: rows, leads, sales, leadRate: visitors ? leads / visitors : 0, saleRate: visitors ? sales / visitors : 0 };
}
