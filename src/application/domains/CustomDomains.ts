import { randomBytes, randomUUID } from "node:crypto";
import { roleAtLeast, type Principal, type Scope } from "../../domain/entities/Account";
import {
    normalizeHostname,
    verificationRecordName,
    verificationRecordValue,
    type CustomDomain,
} from "../../domain/entities/Domain";
import { BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } from "../../domain/errors";
import type { ICustomDomainRepository } from "../../domain/repositories";
import type { IDnsTxtResolver, IDomainHosting, Logger } from "../../domain/services";

const CACHE_TTL_MS = 60_000;
const MAX_DOMAINS_PER_WORKSPACE = 20;

export type DomainView = CustomDomain & {
    verified: boolean;
    /** Ce qu'il faut créer chez l'hébergeur DNS. */
    dns: { txt: { name: string; value: string }; cname: { name: string; target: string } };
    /** HTTPS : géré par Klio chez l'hébergeur (managed) ou par un proxy devant Klio. */
    https: { managed: boolean; status: "attached" | "pending" | "error" | null; error: string | null };
};

export type DomainMatch = { hostname: string; workspaceId: string; rootRedirectUrl: string | null };

/**
 * Domaines personnalisés (ADR-008) : ajout, preuve de propriété par TXT, revérification,
 * et correspondance hôte → domaine vérifié pour la redirection (cache de 60 s).
 */
export class CustomDomains {
    private cache: { at: number; byHost: Map<string, DomainMatch> } | null = null;

    constructor(
        private readonly repo: ICustomDomainRepository,
        private readonly dns: IDnsTxtResolver,
        private readonly ownHost: string,
        private readonly logger: Logger,
        private readonly hosting: IDomainHosting | null = null,
    ) {}

    view(d: CustomDomain): DomainView {
        return {
            ...d,
            verified: d.verifiedAt != null,
            dns: {
                txt: { name: verificationRecordName(d.hostname), value: verificationRecordValue(d.verificationToken) },
                cname: { name: d.hostname, target: this.ownHost },
            },
            https: {
                managed: this.hosting != null,
                status: (d.hostingStatus as DomainView["https"]["status"]) ?? null,
                error: d.hostingError,
            },
        };
    }

    async list(scope: Scope): Promise<DomainView[]> {
        return (await this.repo.listByWorkspace(scope.workspaceId)).map((d) => this.view(d));
    }

    async add(p: Principal, input: { hostname: string; rootRedirectUrl?: string | null }): Promise<DomainView> {
        requireAdmin(p);
        const hostname = normalizeHostname(input.hostname);
        if (!hostname) throw new BusinessRuleError("INVALID_DOMAIN", "Enter a domain name such as go.example.com");
        if (hostname === this.ownHost || hostname.endsWith(`.${this.ownHost}`)) {
            throw new BusinessRuleError("INVALID_DOMAIN", "This is Klio's own domain");
        }
        if ((await this.repo.listByWorkspace(p.workspaceId)).length >= MAX_DOMAINS_PER_WORKSPACE) {
            throw new BusinessRuleError("DOMAIN_LIMIT", `A workspace has ${MAX_DOMAINS_PER_WORKSPACE} domains at most`);
        }
        const created = await this.repo.create({
            id: randomUUID(),
            workspaceId: p.workspaceId,
            hostname,
            verificationToken: randomBytes(18).toString("base64url"),
            rootRedirectUrl: input.rootRedirectUrl ?? null,
        });
        return this.view(created);
    }

    async require(id: string, scope: Scope): Promise<CustomDomain> {
        const d = await this.repo.findById(id);
        if (!d || d.workspaceId !== scope.workspaceId) throw new NotFoundError("Domain");
        return d;
    }

    async verify(p: Principal, id: string, now = new Date()): Promise<DomainView> {
        requireAdmin(p);
        return this.view(await this.check(await this.require(id, p), now));
    }

    async update(p: Principal, id: string, patch: { rootRedirectUrl?: string | null }): Promise<DomainView> {
        requireAdmin(p);
        await this.require(id, p);
        const updated = await this.repo.update(id, patch);
        this.cache = null;
        return this.view(updated);
    }

    async remove(p: Principal, id: string): Promise<void> {
        requireAdmin(p);
        const d = await this.require(id, p);
        const used = await this.repo.countLinks(d.hostname);
        if (used > 0) {
            throw new ConflictError("DOMAIN_IN_USE", `${used} link(s) still use ${d.hostname}: move or delete them first`);
        }
        if (d.hostingStatus) await this.hosting?.detach(d.hostname);
        await this.repo.delete(id);
        this.cache = null;
    }

    /** Domaine vérifié du workspace, pour un lien. null : hôte principal. */
    async assertUsable(hostname: string | null | undefined, scope: Scope): Promise<string | null> {
        if (hostname == null) return null;
        const h = normalizeHostname(hostname);
        const d = h ? await this.repo.findByHostname(h) : null;
        if (!d || d.workspaceId !== scope.workspaceId) throw new BusinessRuleError("UNKNOWN_DOMAIN", `Add ${hostname} to this workspace first`);
        if (!d.verifiedAt) throw new BusinessRuleError("DOMAIN_NOT_VERIFIED", `${d.hostname} is not verified yet`);
        return d.hostname;
    }

    /** Domaine vérifié servi par cet hôte, ou null (hôte principal ou inconnu). */
    async match(host: string): Promise<DomainMatch | null> {
        const h = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
        if (h === this.ownHost) return null;
        const now = Date.now();
        if (!this.cache || now - this.cache.at > CACHE_TTL_MS) {
            const rows = await this.repo.listVerified();
            this.cache = { at: now, byHost: new Map(rows.map((r) => [r.hostname, r])) };
        }
        return this.cache.byHost.get(h) ?? null;
    }

    /** Revérification périodique : un TXT disparu retire le domaine du service. */
    async recheckDue(now: Date, intervalMs: number, limit = 20): Promise<number> {
        const due = await this.repo.findDueForCheck(new Date(now.getTime() - intervalMs), limit);
        for (const d of due) await this.check(d, now);
        return due.length;
    }

    private async check(d: CustomDomain, now: Date): Promise<CustomDomain> {
        const expected = verificationRecordValue(d.verificationToken);
        let found = false;
        let lastError: string | null = null;
        try {
            const records = await this.dns.resolveTxt(verificationRecordName(d.hostname));
            found = records.some((r) => r.trim() === expected);
            if (!found) lastError = records.length ? "TXT record found, but with another value" : "No TXT record found";
        } catch (err) {
            // Panne DNS : on garde l'état précédent plutôt que de couper un domaine en service.
            this.logger.warn({ err: err instanceof Error ? err.message : err, domain: d.hostname }, "domain check failed");
            return this.repo.recordCheck(d.id, { verifiedAt: d.verifiedAt, lastError: "DNS lookup failed, will retry", checkedAt: now });
        }
        let updated = await this.repo.recordCheck(d.id, {
            verifiedAt: found ? (d.verifiedAt ?? now) : null,
            lastError,
            checkedAt: now,
        });
        if (Boolean(d.verifiedAt) !== found) {
            this.cache = null;
            this.logger.info({ domain: d.hostname, verified: found }, "domain verification changed");
        }
        return this.syncHosting(updated, found);
    }

    /**
     * HTTPS chez l'hébergeur : un domaine vérifié y est ajouté (certificat émis par
     * l'hébergeur), un domaine qui perd sa preuve en est retiré. Sans hébergeur : rien.
     */
    private async syncHosting(d: CustomDomain, verified: boolean): Promise<CustomDomain> {
        if (!this.hosting) return d;
        if (verified && d.hostingStatus !== "attached") {
            const state = await this.hosting.attach(d.hostname);
            return this.repo.recordHosting(d.id, { hostingStatus: state.status, hostingError: state.error });
        }
        if (!verified && d.hostingStatus) {
            await this.hosting.detach(d.hostname);
            return this.repo.recordHosting(d.id, { hostingStatus: null, hostingError: null });
        }
        return d;
    }
}

function requireAdmin(p: Principal) {
    if (!roleAtLeast(p.role, "ADMIN")) throw new ForbiddenError("Only admins manage domains");
}
