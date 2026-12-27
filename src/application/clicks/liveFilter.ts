import { DIMENSIONS, type AnalyticsFilters } from "../../domain/analytics";
import { inArea, type Area } from "../../domain/area";
import type { ClickRealtimeEvent } from "../../domain/services";

export type LiveScope = { workspaceId: string; linkId?: string; includeBots: boolean; filters: AnalyticsFilters; area?: Area };

/** Un clic en direct entre-t-il dans les filtres ? Mêmes règles que les statistiques (« unknown » : donnée absente). */
export function matchesLive(event: ClickRealtimeEvent, scope: LiveScope): boolean {
    if (event.workspaceId !== scope.workspaceId) return false;
    if (scope.linkId && event.linkId !== scope.linkId) return false;
    if (!scope.includeBots && event.click.isBot) return false;
    if (scope.area && !(event.position && inArea([event.position.longitude, event.position.latitude], scope.area))) return false;
    return DIMENSIONS.every((d) => scope.filters[d] === undefined || (event.click[d] ?? "unknown") === scope.filters[d]);
}
