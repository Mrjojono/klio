import { describe, expect, it } from "bun:test";
import { LinkLifecycle } from "../../src/application/links/LinkLifecycle";
import { ResolveRedirectUseCase } from "../../src/application/redirect/ResolveRedirect";
import { ClickProtection } from "../../src/application/security/ClickProtection";
import { ScanLinkUseCase } from "../../src/application/security/ScanLink";
import { SecurityAlerts } from "../../src/application/security/SecurityAlerts";
import { SecurityPolicies } from "../../src/application/security/SecurityPolicies";
import { WebhookEmitter } from "../../src/application/webhooks/WebhookEmitter";
import { DEFAULT_WORKSPACE_ID, type Principal } from "../../src/domain/entities/Account";
import { LinkStatus } from "../../src/domain/entities/Link";
import type { SecurityEvent } from "../../src/domain/entities/Security";
import { ForbiddenError, UrlBlockedError } from "../../src/domain/errors";
import type {
    IClickRepository,
    ISecurityEventRepository,
    ISecurityPolicyRepository,
    NewSecurityEvent,
    StoredSecurityPolicy,
} from "../../src/domain/repositories";
import { applyPolicy, matchesDomain, normalizeDomains, type SecurityMode, type SecurityPolicy } from "../../src/domain/security/policy";
import { NoopGeoLocator } from "../../src/infrastructure/geo/geolocators";
import { IpPrivacy } from "../../src/infrastructure/security/ip";
import { ScryptPasswordHasher } from "../../src/infrastructure/security/ScryptPasswordHasher";
import { UserAgentParser } from "../../src/infrastructure/visitor/UserAgentParser";
import {
    FakeScanner,
    InMemoryClicks,
    InMemoryLinks,
    InMemoryWebhooks,
    makeLink,
    makeScan,
    RecordingJobs,
    silentLogger,
} from "../helpers/fakes";
import { detection, rules } from "../helpers/rules";
import type { ScanFacts } from "../../src/domain/security/policy";
import { EMPTY_WORKSPACE_DETECTION, mergeDetection } from "../../src/domain/security/rules";

const THRESHOLDS = { warn: 30, block: 70 };
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";
const policy = (mode: SecurityMode, lists: Partial<SecurityPolicy> = {}): SecurityPolicy => ({
    mode,
    protectedDomains: [],
    allowlist: [],
    blocklist: [],
    ...lists,
});

class InMemoryPolicies implements ISecurityPolicyRepository {
    readonly rows = new Map<string, StoredSecurityPolicy>();
    async find(id: string) {
        return this.rows.get(id) ?? null;
    }
    async save(id: string, p: SecurityPolicy, userId: string | null) {
        const row = { ...p, updatedAt: new Date(), updatedByUserId: userId };
        this.rows.set(id, row);
        return row;
    }
}

class InMemoryEvents implements ISecurityEventRepository {
    readonly rows: SecurityEvent[] = [];
    async create(e: NewSecurityEvent) {
        const row = { ...e, id: crypto.randomUUID(), createdAt: new Date() };
        this.rows.push(row);
        return row;
    }
    async list() {
        return { items: this.rows, nextCursor: null };
    }
    async summary(since: Date) {
        return { since, byAction: { ALLOWED: 0, WARNED: 0, BYPASSED: 0, BLOCKED: 0, MONITORED: 0 }, topBlockedHosts: [] };
    }
}

describe("politique de sécurité : règle pure", () => {
    it("domaines : sous-domaines compris, saisie normalisée", () => {
        expect(matchesDomain("pay.evil.example", "evil.example")).toBe(true);
        expect(matchesDomain("notevil.example", "evil.example")).toBe(false);
        expect(normalizeDomains([" https://Evil.Example/path ", "*.acme.com", "evil.example", ""])).toEqual(["evil.example", "acme.com"]);
    });

    it("liste noire du workspace : blocage, sur toute la chaîne de redirections", () => {
        const scan = makeScan("https://short.example/x", "ALLOW", 0, {
            finalUrl: "https://pay.evil.example/login",
            chain: [{ url: "https://short.example/x", status: 301 }, { url: "https://pay.evil.example/login", status: 200 }],
        });
        const out = applyPolicy(scan, policy("PROTECT", { blocklist: ["evil.example"] }), THRESHOLDS, rules);
        expect(out.verdict).toBe("BLOCK");
        expect(out.signals.map((s) => s.code)).toContain("workspace_blocklist");
    });

    it("liste blanche : coupe les heuristiques, jamais une preuve directe", () => {
        const risky = makeScan("https://partner.example/", "WARN", 40);
        expect(applyPolicy(risky, policy("PROTECT", { allowlist: ["partner.example"] }), THRESHOLDS, rules).verdict).toBe("ALLOW");
        const listed = makeScan("https://partner.example/", "BLOCK", 100, {
            signals: [{ source: "openphish", code: "listed", score: 100, critical: true }],
        });
        expect(applyPolicy(listed, policy("PROTECT", { allowlist: ["partner.example"] }), THRESHOLDS, rules).verdict).toBe("BLOCK");
    });

    it("domaines protégés du client : imitation détectée", () => {
        const scan = makeScan("https://acrne-bank.com/login");
        const out = applyPolicy(scan, policy("PROTECT", { protectedDomains: ["acme-bank.com"] }), THRESHOLDS, rules);
        expect(out.verdict).not.toBe("ALLOW");
        expect(out.signals.some((s) => s.source === "heuristics")).toBe(true);
    });

    it("STRICT : l'avertissement et l'analyse incomplète deviennent des blocages", () => {
        expect(applyPolicy(makeScan("https://a.example/", "WARN", 40), policy("STRICT"), THRESHOLDS, rules).verdict).toBe("BLOCK");
        const partial = makeScan("https://a.example/", "ALLOW", 0, { incomplete: ["urlhaus"] });
        expect(applyPolicy(partial, policy("PROTECT"), THRESHOLDS, rules).verdict).toBe("ALLOW");
        expect(applyPolicy(partial, policy("STRICT"), THRESHOLDS, rules).verdict).toBe("BLOCK");
    });
});

describe("politique de sécurité : workspace et lien", () => {
    const admin: Principal = { userId: "u1", apiKeyId: null, workspaceId: DEFAULT_WORKSPACE_ID, role: "ADMIN", superAdmin: false };

    it("sans politique, le workspace suit le serveur ; un membre ne peut rien changer", async () => {
        const policies = new SecurityPolicies(new InMemoryPolicies(), { serverDefault: "PROTECT", thresholds: THRESHOLDS, detection });
        expect(await policies.forWorkspace(DEFAULT_WORKSPACE_ID)).toMatchObject({ mode: "PROTECT", inherited: true });
        await expect(policies.update({ ...admin, role: "MEMBER" }, policy("OFF"))).rejects.toBeInstanceOf(ForbiddenError);
        const saved = await policies.update(admin, policy("STRICT", { blocklist: ["HTTPS://Evil.example/"] }));
        expect(saved).toMatchObject({ mode: "STRICT", inherited: false, blocklist: ["evil.example"] });
        // Le mode du lien l'emporte sur celui du workspace.
        const link = makeLink({ securityMode: "MONITOR" });
        expect((await policies.forLink(link)).mode).toBe("MONITOR");
        expect((await policies.forLink(makeLink())).mode).toBe("STRICT");
    });

    function setup(mode: SecurityMode | null, verdicts: Record<string, ["ALLOW" | "WARN" | "BLOCK", number]>, linkMode: SecurityMode | null = null) {
        const link = makeLink({ targetUrl: "https://dest.example/", securityMode: linkMode });
        const links = new InMemoryLinks([link]);
        const clicks = new InMemoryClicks(links);
        const jobs = new RecordingJobs();
        const events = new InMemoryEvents();
        const alerts = new SecurityAlerts(jobs, true, silentLogger);
        const lifecycle = new LinkLifecycle(links, new WebhookEmitter(new InMemoryWebhooks(), jobs), alerts);
        const scanner = new FakeScanner(verdicts);
        // Protection désactivée au niveau du serveur : c'est la politique qui décide.
        const protection = new ClickProtection(scanner, events, alerts, Buffer.from("k"), { enabled: false, timeoutMs: 1_000 }, silentLogger);
        const repo = new InMemoryPolicies();
        if (mode) repo.rows.set(DEFAULT_WORKSPACE_ID, { ...policy(mode), updatedAt: new Date(), updatedByUserId: null });
        const policies = new SecurityPolicies(repo, { serverDefault: "OFF", thresholds: THRESHOLDS, detection });
        const uc = new ResolveRedirectUseCase(
            links,
            clicks as unknown as IClickRepository,
            jobs,
            new NoopGeoLocator(),
            new UserAgentParser(),
            new IpPrivacy("secret-secret-secret", "anonymized"),
            new ScryptPasswordHasher(),
            lifecycle,
            silentLogger,
            protection,
            policies,
        );
        const input = { code: link.code, ip: "203.0.113.9", userAgent: DESKTOP, referer: null, query: {} };
        const scanLink = new ScanLinkUseCase(links, scanner, lifecycle, policies);
        return { link, links, clicks, events, scanner, uc, input, scanLink };
    }

    it("OFF : aucune analyse au clic", async () => {
        const t = setup(null, { "https://dest.example": ["BLOCK", 100] });
        expect((await t.uc.execute(t.input)).kind).toBe("redirect");
        expect(t.scanner.calls).toHaveLength(0);
    });

    it("MONITOR : le visiteur passe, l'événement est journalisé, le lien reste actif", async () => {
        const t = setup("MONITOR", { "https://dest.example": ["BLOCK", 100] });
        expect((await t.uc.execute(t.input)).kind).toBe("redirect");
        expect(t.events.rows.map((e) => e.action)).toEqual(["MONITORED"]);
        expect(t.clicks.clicks).toHaveLength(1);
        expect(t.links.byId.get(t.link.id)!.status).toBe(LinkStatus.ACTIVE);
        // La revérification ne bloque pas non plus en MONITOR.
        expect((await t.scanLink.execute(t.link.id, "periodic")).blocked).toBe(false);
    });

    it("PROTECT activé par le workspace alors que le serveur est sur OFF", async () => {
        const t = setup("PROTECT", { "https://dest.example": ["WARN", 40] });
        expect((await t.uc.execute(t.input)).kind).toBe("warning");
    });

    it("STRICT : une destination suspecte est bloquée sans contournement", async () => {
        const t = setup("STRICT", { "https://dest.example": ["WARN", 40] });
        await expect(t.uc.execute(t.input)).rejects.toBeInstanceOf(UrlBlockedError);
        expect(t.events.rows.map((e) => e.action)).toEqual(["BLOCKED"]);
    });

    it("surcharge par lien : un lien en OFF dans un workspace STRICT", async () => {
        const t = setup("STRICT", { "https://dest.example": ["BLOCK", 100] }, "OFF");
        expect((await t.uc.execute(t.input)).kind).toBe("redirect");
        expect(t.scanner.calls).toHaveLength(0);
    });
});

describe("règles de détection du workspace (ADR-010)", () => {
    const facts = (url: string, signals: ScanFacts["signals"] = []): ScanFacts => ({ url, finalUrl: url, chain: [], signals, incomplete: [] });

    it("fusion : les ajouts du workspace s'ajoutent, ses poids priment", () => {
        const merged = mergeDetection(rules, { brands: { acmebank: ["acmebank.com"] }, phishingWords: ["payer"], riskySuffixes: [], scores: { risky_tld: 55 } });
        expect(merged.brands.acmebank).toEqual(["acmebank.com"]);
        expect(merged.brands.paypal).toEqual(rules.brands.paypal);
        expect(merged.phishingWords).toContain("payer");
        expect(merged.scores.risky_tld).toBe(55);
        expect(merged.scores.homograph).toBe(rules.scores.homograph);
        // Sans ajout : les règles communes telles quelles.
        expect(mergeDetection(rules, EMPTY_WORKSPACE_DETECTION)).toBe(rules);
    });

    it("une analyse en cache prend les poids en vigueur ; les preuves directes gardent le leur", () => {
        const cached = facts("https://x.example/", [
            { source: "heuristics", code: "risky_tld", score: 10, detail: ".xyz" },
            { source: "feed:test", code: "listed_in_feed", score: 100, critical: true, detail: "listé" },
        ]);
        const out = applyPolicy(cached, policy("PROTECT"), THRESHOLDS, { ...rules, scores: { ...rules.scores, risky_tld: 0 } });
        expect(out.signals.find((s) => s.code === "risky_tld")?.score).toBe(0);
        expect(out.signals.find((s) => s.code === "listed_in_feed")?.score).toBe(100);
    });

    it("une marque du workspace est cherchée dans l'analyse partagée", () => {
        const ws = mergeDetection(rules, { brands: { acmebank: ["acmebank.com"] }, phishingWords: [], riskySuffixes: [], scores: {} });
        const out = applyPolicy(facts("https://acmebank-login.example/"), policy("PROTECT"), THRESHOLDS, ws, { recheckBrands: true });
        expect(out.signals.map((s) => s.code)).toContain("brand_impersonation");
        // Sans ses règles, un autre workspace ne voit rien.
        expect(applyPolicy(facts("https://acmebank-login.example/"), policy("PROTECT"), THRESHOLDS, rules).signals).toEqual([]);
    });
});
