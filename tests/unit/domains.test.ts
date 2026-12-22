import { describe, expect, it } from "bun:test";
import { CustomDomains } from "../../src/application/domains/CustomDomains";
import { DEFAULT_WORKSPACE_ID, type Principal } from "../../src/domain/entities/Account";
import { normalizeHostname, type CustomDomain } from "../../src/domain/entities/Domain";
import { BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } from "../../src/domain/errors";
import type { ICustomDomainRepository, NewCustomDomain } from "../../src/domain/repositories";
import type { HostingState, IDnsTxtResolver, IDomainHosting } from "../../src/domain/services";
import { silentLogger } from "../helpers/fakes";

class InMemoryDomains implements ICustomDomainRepository {
    readonly rows = new Map<string, CustomDomain>();
    links = new Map<string, number>();
    async create(d: NewCustomDomain) {
        if ([...this.rows.values()].some((r) => r.hostname === d.hostname)) throw new ConflictError("DOMAIN_TAKEN", "taken");
        const row = { ...d, verifiedAt: null, lastCheckedAt: null, lastError: null, hostingStatus: null, hostingError: null, createdAt: new Date() };
        this.rows.set(d.id, row);
        return row;
    }
    async findById(id: string) {
        return this.rows.get(id) ?? null;
    }
    async findByHostname(h: string) {
        return [...this.rows.values()].find((r) => r.hostname === h) ?? null;
    }
    async listByWorkspace(w: string) {
        return [...this.rows.values()].filter((r) => r.workspaceId === w);
    }
    async listVerified() {
        return [...this.rows.values()].filter((r) => r.verifiedAt);
    }
    async findDueForCheck(before: Date, limit: number) {
        return [...this.rows.values()].filter((r) => !r.lastCheckedAt || r.lastCheckedAt < before).slice(0, limit);
    }
    async recordCheck(id: string, r: { verifiedAt: Date | null; lastError: string | null; checkedAt: Date }) {
        const row = { ...this.rows.get(id)!, verifiedAt: r.verifiedAt, lastError: r.lastError, lastCheckedAt: r.checkedAt };
        this.rows.set(id, row);
        return row;
    }
    async recordHosting(id: string, state: { hostingStatus: string | null; hostingError: string | null }) {
        const row = { ...this.rows.get(id)!, ...state };
        this.rows.set(id, row);
        return row;
    }
    async update(id: string, patch: { rootRedirectUrl?: string | null }) {
        const row = { ...this.rows.get(id)!, ...patch };
        this.rows.set(id, row);
        return row;
    }
    async delete(id: string) {
        this.rows.delete(id);
    }
    async countLinks(h: string) {
        return this.links.get(h) ?? 0;
    }
}

class FakeDns implements IDnsTxtResolver {
    readonly records = new Map<string, string[]>();
    failing = false;
    async resolveTxt(name: string) {
        if (this.failing) throw Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
        return this.records.get(name) ?? [];
    }
}

class FakeHosting implements IDomainHosting {
    readonly attached = new Set<string>();
    next: HostingState = { status: "attached", error: null };
    calls: string[] = [];
    async attach(h: string) {
        this.calls.push(`attach ${h}`);
        if (this.next.status !== "error") this.attached.add(h);
        return this.next;
    }
    async detach(h: string) {
        this.calls.push(`detach ${h}`);
        this.attached.delete(h);
    }
}

const admin: Principal = { userId: "u1", apiKeyId: null, workspaceId: DEFAULT_WORKSPACE_ID, role: "ADMIN", superAdmin: false };

function setup() {
    const repo = new InMemoryDomains();
    const dns = new FakeDns();
    const domains = new CustomDomains(repo, dns, "klio.example.com", silentLogger);
    return { repo, dns, domains };
}

describe("domaines personnalisés", () => {
    it("normalise le nom saisi et refuse ce qui n'est pas un domaine public", () => {
        expect(normalizeHostname(" https://Go.Acme.com/promo ")).toBe("go.acme.com");
        expect(normalizeHostname("go.acme.com.")).toBe("go.acme.com");
        expect(normalizeHostname("liens.café.fr")).toBe("liens.xn--caf-dma.fr");
        for (const bad of ["acme", "192.168.1.10", "go.acme.local", "-x.acme.com", "a..b.com", "go.acme.test", "x".repeat(64) + ".com"]) {
            expect(normalizeHostname(bad)).toBeNull();
        }
    });

    it("ajout par un admin, vérification par TXT, correspondance d'hôte", async () => {
        const t = setup();
        await expect(t.domains.add({ ...admin, role: "MEMBER" }, { hostname: "go.acme.com" })).rejects.toBeInstanceOf(ForbiddenError);
        await expect(t.domains.add(admin, { hostname: "links.klio.example.com" })).rejects.toBeInstanceOf(BusinessRuleError);
        const d = await t.domains.add(admin, { hostname: "Go.Acme.com" });
        expect(d).toMatchObject({ hostname: "go.acme.com", verified: false, dns: { txt: { name: "_klio.go.acme.com" }, cname: { target: "klio.example.com" } } });
        await expect(t.domains.add(admin, { hostname: "go.acme.com" })).rejects.toBeInstanceOf(ConflictError);

        // Pas encore de TXT : non vérifié, explication, pas servi.
        expect(await t.domains.verify(admin, d.id)).toMatchObject({ verified: false, lastError: "No TXT record found" });
        await expect(t.domains.assertUsable("go.acme.com", admin)).rejects.toMatchObject({ code: "DOMAIN_NOT_VERIFIED" });

        t.dns.records.set("_klio.go.acme.com", ["v=spf1 -all", d.dns.txt.value]);
        expect(await t.domains.verify(admin, d.id)).toMatchObject({ verified: true, lastError: null });
        expect(await t.domains.assertUsable("GO.ACME.COM", admin)).toBe("go.acme.com");
        expect(await t.domains.match("go.acme.com:443")).toMatchObject({ hostname: "go.acme.com" });
        expect(await t.domains.match("klio.example.com")).toBeNull();

        // Un autre workspace ne peut ni le voir ni l'utiliser.
        const other = { ...admin, workspaceId: "w2" };
        await expect(t.domains.verify(other, d.id)).rejects.toBeInstanceOf(NotFoundError);
        await expect(t.domains.assertUsable("go.acme.com", other)).rejects.toMatchObject({ code: "UNKNOWN_DOMAIN" });
    });

    it("revérification : une panne DNS garde l'état, un TXT retiré coupe le domaine", async () => {
        const t = setup();
        const d = await t.domains.add(admin, { hostname: "go.acme.com" });
        t.dns.records.set("_klio.go.acme.com", [d.dns.txt.value]);
        await t.domains.verify(admin, d.id);
        const later = new Date(Date.now() + 2 * 86_400_000);

        t.dns.failing = true;
        expect(await t.domains.recheckDue(later, 86_400_000)).toBe(1);
        expect(t.repo.rows.get(d.id)).toMatchObject({ lastError: "DNS lookup failed, will retry" });
        expect(t.repo.rows.get(d.id)!.verifiedAt).not.toBeNull();

        t.dns.failing = false;
        t.dns.records.clear();
        await t.domains.recheckDue(new Date(later.getTime() + 2 * 86_400_000), 86_400_000);
        expect(t.repo.rows.get(d.id)!.verifiedAt).toBeNull();
        expect(await t.domains.match("go.acme.com")).toBeNull();
    });

    it("suppression refusée tant que des liens utilisent le domaine", async () => {
        const t = setup();
        const d = await t.domains.add(admin, { hostname: "go.acme.com" });
        t.repo.links.set("go.acme.com", 2);
        await expect(t.domains.remove(admin, d.id)).rejects.toMatchObject({ code: "DOMAIN_IN_USE" });
        t.repo.links.set("go.acme.com", 0);
        await t.domains.remove(admin, d.id);
        expect(await t.domains.list(admin)).toHaveLength(0);
    });

    it("HTTPS chez l'hébergeur : ajouté une fois vérifié, réessayé après une erreur, retiré ensuite", async () => {
        const repo = new InMemoryDomains();
        const dns = new FakeDns();
        const hosting = new FakeHosting();
        const domains = new CustomDomains(repo, dns, "klio.example.com", silentLogger, hosting);
        const d = await domains.add(admin, { hostname: "go.acme.com" });
        expect(d.https).toEqual({ managed: true, status: null, error: null });

        // Pas vérifié : rien chez l'hébergeur.
        await domains.verify(admin, d.id);
        expect(hosting.calls).toEqual([]);

        // Vérifié, mais l'hébergeur refuse (quota) : l'erreur est visible et l'ajout réessayé.
        dns.records.set("_klio.go.acme.com", [d.dns.txt.value]);
        hosting.next = { status: "error", error: "Render: custom domain limit reached" };
        expect((await domains.verify(admin, d.id)).https).toMatchObject({ status: "error", error: "Render: custom domain limit reached" });
        hosting.next = { status: "attached", error: null };
        expect((await domains.verify(admin, d.id)).https).toMatchObject({ status: "attached", error: null });
        expect(hosting.attached.has("go.acme.com")).toBe(true);

        // Déjà attaché : pas de nouvel appel.
        await domains.verify(admin, d.id);
        expect(hosting.calls.filter((c) => c.startsWith("attach"))).toHaveLength(2);

        // TXT retiré : retiré de l'hébergeur.
        dns.records.clear();
        expect((await domains.verify(admin, d.id)).https.status).toBeNull();
        expect(hosting.attached.has("go.acme.com")).toBe(false);

        // Suppression d'un domaine attaché : retiré aussi.
        dns.records.set("_klio.go.acme.com", [d.dns.txt.value]);
        await domains.verify(admin, d.id);
        await domains.remove(admin, d.id);
        expect(hosting.calls.at(-1)).toBe("detach go.acme.com");

        // Sans hébergeur configuré : HTTPS géré par un proxy.
        const plain = new CustomDomains(new InMemoryDomains(), dns, "klio.example.com", silentLogger);
        expect((await plain.add(admin, { hostname: "go.acme.com" })).https).toEqual({ managed: false, status: null, error: null });
    });
});
