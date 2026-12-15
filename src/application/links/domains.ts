import type { Scope } from "../../domain/entities/Account";
import { BusinessRuleError } from "../../domain/errors";

/** Ce dont les liens ont besoin des domaines personnalisés (ADR-008). */
export type DomainChecker = { assertUsable(hostname: string | null | undefined, scope: Scope): Promise<string | null> };

export async function usableDomain(domains: DomainChecker | null, hostname: string | null | undefined, scope: Scope) {
    if (hostname == null) return null;
    if (!domains) throw new BusinessRuleError("UNKNOWN_DOMAIN", "Custom domains are not available");
    return domains.assertUsable(hostname, scope);
}
