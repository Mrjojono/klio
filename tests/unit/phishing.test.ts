import { DEFAULT_WORKSPACE_ID } from "../../src/domain/entities/Account";
import { describe, expect, it } from "bun:test";
import { canonicalJson, computeAuditLeaf, payloadDigest } from "../../src/shared/auditLeaf";
import { CampaignAdmin, renderTemplate } from "../../src/application/campaigns/Campaigns";
import { LinkLifecycle } from "../../src/application/links/LinkLifecycle";
import { extractUrls, rewriteHtml, rewriteText } from "../../src/application/mail/links";
import { RewriteEmailUseCase } from "../../src/application/mail/RewriteEmail";
import { ResolveRedirectUseCase } from "../../src/application/redirect/ResolveRedirect";
import { ReportAbuseUseCase } from "../../src/application/security/AbuseReports";
import { ClickProtection } from "../../src/application/security/ClickProtection";
import { SafeLinks } from "../../src/application/security/SafeLinks";
import { SecurityAlerts } from "../../src/application/security/SecurityAlerts";
import { UrlScanner, type ScanConfig } from "../../src/application/security/UrlScanner";
import { WebhookEmitter } from "../../src/application/webhooks/WebhookEmitter";
import { LinkStatus } from "../../src/domain/entities/Link";
import type { AbuseReport, SecurityEvent, UrlScan } from "../../src/domain/entities/Security";
import { BusinessRuleError, UrlBlockedError } from "../../src/domain/errors";
import type {
    IAbuseReportRepository,
    IClickRepository,
    IScanRepository,
    ISecurityEventRepository,
    NewAbuseReport,
    NewSecurityEvent,
    NewUrlScan,
} from "../../src/domain/repositories";
import { analyzeHost, analyzeUrl, editDistance, skeleton } from "../../src/domain/security/lookalike";
import { assessRisk } from "../../src/domain/security/risk";
import { feedKey, registrableDomain } from "../../src/domain/security/urls";
import type { IRedirectResolver, IThreatSource, RedirectChain } from "../../src/domain/services";
import { NoopGeoLocator } from "../../src/infrastructure/geo/geolocators";
import { IpPrivacy } from "../../src/infrastructure/security/ip";
import { ScryptPasswordHasher } from "../../src/infrastructure/security/ScryptPasswordHasher";
import { HttpRedirectResolver, metaRefreshTarget } from "../../src/infrastructure/threats/HttpRedirectResolver";
import { UserAgentParser } from "../../src/infrastructure/visitor/UserAgentParser";
import { addressOf, collectTextParts, decodeWords, topHeader, transformMessage } from "../../src/shared/mime";
import {
    FakeScanner,
    InMemoryClicks,
    InMemoryLinks,
    InMemoryWebhooks,
    makeLink,
    RecordingJobs,
    silentLogger,
} from "../helpers/fakes";
import { rules } from "../helpers/rules";

const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";
const codes = (signals: { code: string }[]) => signals.map((s) => s.code);

// --- Faux dépôts ------------------------------------------------------------------------

class InMemoryScans implements IScanRepository {
    readonly rows: UrlScan[] = [];
    async create(scan: NewUrlScan, screenshot: Uint8Array | null) {
        const row = { ...scan, hasScreenshot: screenshot != null, createdAt: new Date() };
        this.rows.push(row);
        return row;
    }
    async findLatest(hash: string, since: Date) {
        return [...this.rows].reverse().find((r) => r.urlHash === hash && r.createdAt >= since) ?? null;
    }
    async findById(id: string) {
        return this.rows.find((r) => r.id === id) ?? null;
    }
    async findScreenshot() {
        return null;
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

class InMemoryReports implements IAbuseReportRepository {
    readonly rows: AbuseReport[] = [];
    async create(r: NewAbuseReport) {
        const existing = this.rows.find((x) => x.linkId === r.linkId && x.ipHash === r.ipHash);
        if (existing) return { report: existing, created: false };
        const row: AbuseReport = { ...r, id: crypto.randomUUID(), status: "OPEN", resolution: null, createdAt: new Date(), resolvedAt: null };
        this.rows.push(row);
        return { report: row, created: true };
    }
    async findById(id: string) {
        return this.rows.find((r) => r.id === id) ?? null;
    }
    async countOpen(linkId: string) {
        return this.rows.filter((r) => r.linkId === linkId && r.status === "OPEN").length;
    }
    async list() {
        return { items: this.rows, nextCursor: null };
    }
    async resolveOpenForLink() {
        return 0;
    }
    async resolve() {}
}

const noRedirects: IRedirectResolver = {
    async resolve(url): Promise<RedirectChain> {
        return { hops: [{ url, status: 200 }], finalUrl: url, internal: false, error: null };
    },
};

const listedSource = (listed: string[]): IThreatSource => ({
    name: "feed:test",
    async check(urls) {
        return urls
            .filter((u) => listed.includes(u))
            .map(() => ({ source: "feed:test", code: "listed_in_feed", critical: true, score: 100, detail: "listé" }));
    },
});

const baseConfig: ScanConfig = {
    ownHost: "klio.test",
    protectedDomains: ["entreprise.fr"],
    rules: () => rules,
    allowlist: [],
    blocklist: [],
    thresholds: { warn: 30, block: 70 },
    resolveRedirects: "shorteners",
    cacheTtlMs: 60_000,
    failMode: "open",
};

function scanner(options: Partial<{ sources: IThreatSource[]; redirects: IRedirectResolver; config: Partial<ScanConfig> }> = {}) {
    const scans = new InMemoryScans();
    const s = new UrlScanner(
        options.sources ?? [],
        options.redirects ?? noRedirects,
        null,
        null,
        scans,
        { ...baseConfig, ...options.config },
        silentLogger,
    );
    return { scanner: s, scans };
}

const fastScan = { trigger: "click" as const, timeoutMs: 1_000, useCache: true };

// --- Domaine ------------------------------------------------------------------------------

describe("détection d'imitation de domaine", () => {
    const brands = ["entreprise.fr"];

    it("reconnaît le domaine protégé et ses sous-domaines comme légitimes", () => {
        expect(analyzeHost("entreprise.fr", brands, rules)).toEqual([]);
        expect(analyzeHost("mail.entreprise.fr", brands, rules)).toEqual([]);
    });

    it("détecte les fautes de frappe volontaires et les chiffres déguisés", () => {
        expect(codes(analyzeHost("entrepirse.fr", brands, rules))).toContain("typosquat");
        expect(codes(analyzeHost("entreprlse.fr", brands, rules))).toContain("homograph");
        expect(codes(analyzeHost("entrepr1se.fr", brands, rules))).toContain("homograph");
    });

    it("détecte les caractères cyrilliques et le mélange d'alphabets", () => {
        // « е » cyrillique (U+0435) à la place du « e » latin.
        const host = new URL("https://еntreprise.fr").hostname;
        const found = codes(analyzeHost(host, brands, rules));
        expect(found).toContain("mixed_script");
        expect(found).toContain("homograph");
    });

    it("détecte l'extension changée, la marque en sous-domaine et dans le nom", () => {
        expect(codes(analyzeHost("entreprise.com", brands, rules))).toContain("tld_swap");
        expect(codes(analyzeHost("entreprise.fr.connexion-securisee.com", brands, rules))).toContain("brand_in_subdomain");
        expect(codes(analyzeHost("entreprise-paiement.com", brands, rules))).toContain("brand_in_domain");
        expect(analyzeHost("example.org", brands, rules)).toEqual([]);
    });

    it("signale les URL piégées (identifiants avant @, IP, http)", () => {
        const found = codes(analyzeUrl("http://entreprise.fr@203.0.113.7:8080/login", brands, rules));
        expect(found).toEqual(expect.arrayContaining(["credentials_in_url", "ip_host", "no_tls", "unusual_port"]));
    });

    it("squelette et distance d'édition", () => {
        expect(skeleton("paypa1", rules.confusables)).toBe(skeleton("paypal", rules.confusables));
        expect(skeleton("rnicrosoft", rules.confusables)).toBe(skeleton("microsoft", rules.confusables));
        expect(editDistance("entreprise", "entrepirse")).toBe(1);
        expect(registrableDomain("login.entreprise.co.uk")).toBe("entreprise.co.uk");
    });
});

describe("marques connues (sans PROTECTED_DOMAINS)", () => {
    const t = { warn: 30, block: 70 };

    it("bloque une marque connue citée sur un site jetable", () => {
        const signals = analyzeUrl("http://paypal-secure-login.account-verify-update.xyz/signin", [], rules);
        expect(codes(signals)).toEqual(expect.arrayContaining(["brand_impersonation", "phishing_words", "risky_tld", "no_tls"]));
        expect(assessRisk(signals, t).verdict).toBe("BLOCK");
    });

    it("avertit dès qu'une marque est citée hors de ses domaines", () => {
        expect(assessRisk(analyzeHost("netflix-billing.com", [], rules), t).verdict).toBe("WARN");
        expect(codes(analyzeHost("login.microsoft.example.net", [], rules))).toContain("brand_impersonation");
    });

    it("laisse passer les domaines officiels et les mots qui contiennent seulement la marque", () => {
        expect(analyzeHost("www.paypal.com", [], rules)).toEqual([]);
        expect(analyzeHost("accounts.dhl.de", [], rules)).toEqual([]);
        expect(analyzeHost("paypalorama.com", [], rules)).toEqual([]);
        expect(analyzeHost("example.com", [], rules)).toEqual([]);
        expect(assessRisk(analyzeHost("account.example.com", [], rules), t).verdict).toBe("ALLOW");
    });

    it("un domaine protégé du client prend le relais de la liste intégrée", () => {
        expect(codes(analyzeHost("paypal-login.com", ["paypal.com"], rules))).not.toContain("brand_impersonation");
        expect(codes(analyzeHost("paypal-login.com", ["paypal.com"], rules))).toContain("brand_in_domain");
    });
});

describe("score de risque", () => {
    it("additionne, plafonne et applique les seuils", () => {
        const t = { warn: 30, block: 70 };
        expect(assessRisk([], t)).toEqual({ score: 0, verdict: "ALLOW" });
        expect(assessRisk([{ source: "x", code: "a", score: 40 }], t).verdict).toBe("WARN");
        expect(assessRisk([{ source: "x", code: "a", score: 60 }, { source: "x", code: "b", score: 60 }], t)).toEqual({
            score: 100,
            verdict: "BLOCK",
        });
        expect(assessRisk([{ source: "feed", code: "listed", score: 0, critical: true }], t).verdict).toBe("BLOCK");
    });

    it("normalise les URL pour les flux de menaces", () => {
        expect(feedKey("https://WWW.Evil.com/login/?a=1#x")).toBe("evil.com/login");
        expect(feedKey("http://evil.com/")).toBe("evil.com");
        expect(feedKey("ftp://evil.com")).toBeNull();
    });
});

// --- Analyse ------------------------------------------------------------------------------

describe("UrlScanner", () => {
    it("bloque une URL présente dans un flux de menaces", async () => {
        const { scanner: s } = scanner({ sources: [listedSource(["https://evil.example/login"])] });
        const scan = await s.scan("https://evil.example/login", fastScan);
        expect(scan.verdict).toBe("BLOCK");
        expect(scan.score).toBe(100);
    });

    it("avertit ou bloque une imitation de domaine protégé", async () => {
        const { scanner: s } = scanner();
        expect((await s.scan("https://entreprise-paiement.com/", fastScan)).verdict).toBe("WARN");
        expect((await s.scan("https://entrepr1se.fr/login", fastScan)).verdict).toBe("BLOCK");
        expect((await s.scan("https://entreprise.fr/rh", fastScan)).verdict).toBe("ALLOW");
    });

    it("la liste blanche coupe les heuristiques, pas les flux", async () => {
        const { scanner: s } = scanner({
            sources: [listedSource(["https://entreprise.com/compromis"])],
            config: { allowlist: ["entreprise.com"] },
        });
        expect((await s.scan("https://entreprise.com/", fastScan)).verdict).toBe("ALLOW");
        expect((await s.scan("https://entreprise.com/compromis", fastScan)).verdict).toBe("BLOCK");
    });

    it("réutilise un verdict récent", async () => {
        const { scanner: s, scans } = scanner();
        const first = await s.scan("https://example.org/", fastScan);
        const second = await s.scan("https://example.org/#ancre", fastScan);
        expect(second.id).toBe(first.id);
        expect(scans.rows).toHaveLength(1);
    });

    it("une source trop lente rend l'analyse incomplète (fail-open ou avertissement)", async () => {
        const slow: IThreatSource = { name: "slow", check: () => new Promise((r) => setTimeout(() => r([]), 500)) };
        const open = await scanner({ sources: [slow] }).scanner.scan("https://example.org/", { ...fastScan, timeoutMs: 50 });
        expect(open.incomplete).toEqual(["slow"]);
        expect(open.verdict).toBe("ALLOW");
        const strict = await scanner({ sources: [slow], config: { failMode: "warn" } }).scanner.scan("https://example.org/", {
            ...fastScan,
            timeoutMs: 50,
        });
        expect(strict.verdict).toBe("WARN");
    });

    it("ne suit les redirections que pour les raccourcisseurs (liens à usage unique)", async () => {
        const followed: string[] = [];
        const redirects: IRedirectResolver = {
            async resolve(url) {
                followed.push(url);
                return {
                    hops: [{ url, status: 301 }, { url: "https://evil.example/kit", status: 200 }],
                    finalUrl: "https://evil.example/kit",
                    internal: false,
                    error: null,
                };
            },
        };
        const { scanner: s } = scanner({ redirects, sources: [listedSource(["https://evil.example/kit"])] });
        expect((await s.scan("https://site.example/magic-login?t=1", fastScan)).verdict).toBe("ALLOW");
        const viaShortener = await s.scan("https://bit.ly/abc", fastScan);
        expect(followed).toEqual(["https://bit.ly/abc"]);
        expect(viaShortener.finalUrl).toBe("https://evil.example/kit");
        expect(viaShortener.verdict).toBe("BLOCK");
    });
});

describe("HttpRedirectResolver", () => {
    it("suit 3xx et meta refresh, et s'arrête au réseau interne", async () => {
        const server = Bun.serve({
            port: 0,
            fetch(req) {
                const path = new URL(req.url).pathname;
                if (path === "/a") return new Response(null, { status: 302, headers: { location: "/b" } });
                if (path === "/b") {
                    return new Response('<html><meta http-equiv="refresh" content="0; url=/c"></html>', {
                        headers: { "content-type": "text/html" },
                    });
                }
                return new Response("fin", { headers: { "content-type": "text/plain" } });
            },
        });
        try {
            const base = `http://127.0.0.1:${server.port}`;
            const open = await new HttpRedirectResolver(true).resolve(`${base}/a`, { maxHops: 5, timeoutMs: 3_000 });
            expect(open.finalUrl).toBe(`${base}/c`);
            expect(open.hops.map((h) => h.status)).toEqual([302, 200, 200]);

            const guarded = await new HttpRedirectResolver(false).resolve(`${base}/a`, { maxHops: 5, timeoutMs: 3_000 });
            expect(guarded).toMatchObject({ internal: true, hops: [{ url: `${base}/a`, status: null }] });
        } finally {
            server.stop(true);
        }
    });

    it("lit les balises meta refresh", () => {
        expect(metaRefreshTarget(`<META HTTP-EQUIV="Refresh" CONTENT="5;URL='https://x.example/?a=1&amp;b=2'">`)).toBe(
            "https://x.example/?a=1&b=2",
        );
        expect(metaRefreshTarget("<meta charset=utf-8>")).toBeNull();
    });
});

// --- E-mail -------------------------------------------------------------------------------

describe("réécriture des liens", () => {
    const wrap = (url: string) => (url.includes("interne") ? null : `https://klio.test/s/${encodeURIComponent(url)}`);

    it("HTML : href décodé puis réencodé, liens internes intacts", () => {
        const { html, count } = rewriteHtml(
            `<a href="https://a.example/?x=1&amp;y=2">A</a> <a class=b href='https://interne.local'>B</a> <a href="mailto:x@y.z">M</a>`,
            wrap,
        );
        expect(count).toBe(1);
        expect(html).toContain(`href="https://klio.test/s/${encodeURIComponent("https://a.example/?x=1&y=2")}"`);
        expect(html).toContain(`href='https://interne.local'`);
        expect(html).toContain("mailto:x@y.z");
    });

    it("texte : ponctuation de fin conservée", () => {
        const { text, count } = rewriteText("Voir https://a.example/page. Ou (https://b.example/x).", wrap);
        expect(count).toBe(2);
        expect(text).toEndWith(`${encodeURIComponent("https://b.example/x")}).`);
        expect(text).toContain(`${encodeURIComponent("https://a.example/page")}. Ou`);
    });

    it("extrait les URL des href et du texte visible", () => {
        expect(extractUrls("text/html", `<a href="https://a.example">https://b.example</a>`).sort()).toEqual([
            "https://a.example",
            "https://b.example",
        ]);
    });
});

const MESSAGE = [
    "From: =?utf-8?B?SsOpcsO0bWU=?= <jerome@entreprise.fr>",
    "To: verif@entreprise.fr",
    "Subject: =?utf-8?Q?Facture_impay=C3=A9e?=",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="outer"',
    "",
    "--outer",
    'Content-Type: multipart/alternative; boundary="alt"',
    "",
    "--alt",
    "Content-Type: text/plain; charset=iso-8859-1",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "R=E9glez ici : https://pay.example/facture",
    "--alt",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from('<p>Réglez <a href="https://pay.example/facture">ici</a></p>').toString("base64"),
    "--alt--",
    "--outer",
    "Content-Type: message/rfc822",
    "",
    "Subject: transféré",
    "Content-Type: text/plain",
    "",
    "Ancien lien https://old.example/x",
    "--outer",
    'Content-Type: text/plain; name="notes.txt"',
    "Content-Disposition: attachment",
    "",
    "piece jointe https://attachment.example/ne-pas-toucher",
    "--outer--",
    "",
].join("\r\n");

describe("MIME", () => {
    const raw = Buffer.from(MESSAGE, "latin1");

    it("lit les en-têtes encodés et les parties texte, messages transférés compris", () => {
        expect(topHeader(raw, "subject")).toBe("Facture impayée");
        expect(addressOf(topHeader(raw, "from"))).toBe("jerome@entreprise.fr");
        expect(decodeWords("=?utf-8?B?SsOpcsO0bWU=?=")).toBe("Jérôme");
        const parts = collectTextParts(raw);
        expect(parts.map((p) => p.type)).toEqual(["text/plain", "text/html", "text/plain"]);
        expect(parts[0]!.text).toContain("Réglez ici");
    });

    it("réécrit les parties texte, laisse le reste à l'octet près", () => {
        const out = Buffer.from(
            transformMessage(raw, (type, text) => text.replaceAll("https://pay.example/facture", "https://klio.test/s/X")),
        ).toString("latin1");
        expect(out).toContain("https://attachment.example/ne-pas-toucher");
        expect(out).toContain("Ancien lien https://old.example/x");
        expect(out.startsWith(MESSAGE.slice(0, MESSAGE.indexOf("--alt")))).toBe(true);
        const parts = collectTextParts(Buffer.from(out, "latin1"));
        expect(parts[0]!.text).toBe("Réglez ici : https://klio.test/s/X");
        expect(parts[1]!.text).toContain('href="https://klio.test/s/X"');
        expect(out).toContain("--outer--");
    });

    it("un message sans lien ressort identique", () => {
        const plain = Buffer.from("Subject: x\r\n\r\nBonjour\r\n");
        expect(transformMessage(plain, () => null)).toBe(plain);
    });
});

describe("liens protégés (/s/)", () => {
    const protection = new ClickProtection(
        new FakeScanner({ "https://evil.example": ["BLOCK", 100], "https://shady.example": ["WARN", 40] }),
        new InMemoryEvents(),
        new SecurityAlerts(new RecordingJobs(), false, silentLogger),
        Buffer.from("ack-key"),
        { enabled: true, timeoutMs: 1_000 },
        silentLogger,
    );
    const safe = new SafeLinks(Buffer.from("safelink-key"), "https://klio.test", protection, ["entreprise.fr"]);

    it("signe l'URL d'origine et refuse un jeton modifié", () => {
        const wrapped = safe.wrap("https://a.example/x?y=1");
        expect(safe.unwrapUrl(wrapped)).toBe("https://a.example/x?y=1");
        const token = wrapped.split("/s/")[1]!;
        const forged = `${Buffer.from("https://evil.example").toString("base64url")}.${token.split(".")[1]}`;
        expect(safe.unwrap(forged)).toBeNull();
        expect(safe.shouldWrap("https://intranet.entreprise.fr/rh")).toBe(false);
        expect(safe.shouldWrap("https://klio.test/abc")).toBe(false);
        expect(safe.shouldWrap("mailto:a@b.c")).toBe(false);
    });

    it("bloque, avertit, puis laisse passer avec l'acquittement", async () => {
        const ctx = { ipHash: "h", userAgent: DESKTOP };
        await expect(safe.open("https://evil.example/", ctx)).rejects.toBeInstanceOf(UrlBlockedError);
        const warned = await safe.open("https://shady.example/", ctx);
        expect(warned.kind).toBe("warning");
        if (warned.kind !== "warning") return;
        expect(await safe.open("https://shady.example/", { ...ctx, ack: warned.ack })).toEqual({
            kind: "redirect",
            url: "https://shady.example/",
        });
        // L'acquittement est lié à l'URL.
        expect((await safe.open("https://shady.example/autre", { ...ctx, ack: warned.ack })).kind).toBe("warning");
        expect(await safe.open("https://ok.example/", ctx)).toEqual({ kind: "redirect", url: "https://ok.example/" });
    });

    it("réécrit un e-mail complet", () => {
        const { message, rewritten } = new RewriteEmailUseCase(safe).execute(Buffer.from(MESSAGE, "latin1"));
        expect(rewritten).toBe(3);
        const urls = collectTextParts(message).flatMap((p) => extractUrls(p.type, p.text));
        expect(urls.every((u) => u.startsWith("https://klio.test/s/"))).toBe(true);
        expect(urls.map((u) => safe.unwrapUrl(u))).toContain("https://pay.example/facture");
    });
});

// --- Redirection protégée -------------------------------------------------------------

describe("protection au clic des liens courts", () => {
    function setup(verdicts: Record<string, ["ALLOW" | "WARN" | "BLOCK", number]>) {
        const link = makeLink({ targetUrl: "https://dest.example/" });
        const links = new InMemoryLinks([link]);
        const clicks = new InMemoryClicks(links);
        const jobs = new RecordingJobs();
        const events = new InMemoryEvents();
        const alerts = new SecurityAlerts(jobs, true, silentLogger);
        const lifecycle = new LinkLifecycle(links, new WebhookEmitter(new InMemoryWebhooks(), jobs), alerts);
        const protection = new ClickProtection(
            new FakeScanner(verdicts),
            events,
            alerts,
            Buffer.from("k"),
            { enabled: true, timeoutMs: 1_000 },
            silentLogger,
        );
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
        );
        const input = { code: link.code, ip: "203.0.113.9", userAgent: DESKTOP, referer: null, query: {} };
        return { link, links, clicks, jobs, events, uc, input };
    }

    it("destination dangereuse : bloquée, lien bloqué, alerte, aucun clic compté", async () => {
        const t = setup({ "https://dest.example": ["BLOCK", 100] });
        await expect(t.uc.execute(t.input)).rejects.toBeInstanceOf(UrlBlockedError);
        expect(t.links.byId.get(t.link.id)).toMatchObject({ status: LinkStatus.BLOCKED, blockedReason: "dangerous_destination" });
        expect(t.clicks.clicks).toHaveLength(0);
        expect(t.events.rows.map((e) => e.action)).toEqual(["BLOCKED"]);
        expect(t.jobs.jobs.map((j) => j.name)).toEqual(expect.arrayContaining(["security.alert"]));
        // Le lien bloqué n'est plus utilisable.
        await expect(t.uc.execute(t.input)).rejects.toMatchObject({ reason: "blocked" });
    });

    it("destination suspecte : avertissement, puis clic compté après acquittement", async () => {
        const t = setup({ "https://dest.example": ["WARN", 40] });
        const first = await t.uc.execute(t.input);
        expect(first.kind).toBe("warning");
        expect(t.clicks.clicks).toHaveLength(0);
        if (first.kind !== "warning") return;
        const second = await t.uc.execute({ ...t.input, ack: first.ack });
        expect(second.kind).toBe("redirect");
        expect(t.clicks.clicks).toHaveLength(1);
        expect(t.events.rows.map((e) => e.action)).toEqual(["WARNED", "BYPASSED"]);
        expect(await t.uc.execute({ ...t.input, ack: "faux.jeton" })).toMatchObject({ kind: "warning" });
    });

    it("un robot, ou qui se présente comme tel, n'atteint pas une destination bloquée", async () => {
        const t = setup({ "https://dest.example": ["BLOCK", 100] });
        const robot = { ...t.input, userAgent: "Googlebot/2.1 (+http://www.google.com/bot.html)" };
        await expect(t.uc.execute(robot)).rejects.toBeInstanceOf(UrlBlockedError);
    });
});

describe("signalements d'abus", () => {
    it("chaque signalement relance une analyse ; au seuil, le lien est bloqué", async () => {
        const link = makeLink();
        const links = new InMemoryLinks([link]);
        const jobs = new RecordingJobs();
        const alerts = new SecurityAlerts(jobs, false, silentLogger);
        const lifecycle = new LinkLifecycle(links, new WebhookEmitter(new InMemoryWebhooks(), jobs), alerts);
        const uc = new ReportAbuseUseCase(links, new InMemoryReports(), lifecycle, jobs, alerts, 2, silentLogger);

        const first = await uc.execute({ code: link.code, reason: "phishing", ipHash: "a" });
        expect(first).toMatchObject({ created: true, blocked: false });
        expect((await uc.execute({ code: link.code, reason: "phishing", ipHash: "a" })).created).toBe(false);
        expect((await uc.execute({ code: link.code, reason: "scam", ipHash: "b" })).blocked).toBe(true);
        expect(links.byId.get(link.id)!.status).toBe(LinkStatus.BLOCKED);
        expect(jobs.jobs.filter((j) => j.name === "link.scan")).toHaveLength(2);
    });
});

describe("campagnes de sensibilisation", () => {
    const admin = new CampaignAdmin({} as never, new RecordingJobs(), true);
    const valid = {
        name: "T1",
        subject: "Votre colis",
        fromName: "Service colis",
        fromEmail: "colis@exercice.example",
        html: "<p>Bonjour {{firstName}}, <a href=\"{{link}}\">suivre</a></p>",
        authorizedBy: "RSSI",
        employeesInformedAt: new Date(Date.now() - 86_400_000),
    };

    it("exige un lien et des employés informés au préalable", async () => {
        await expect(admin.create({ ...valid, html: "<p>pas de lien</p>" }, { workspaceId: DEFAULT_WORKSPACE_ID })).rejects.toMatchObject({
            code: "TEMPLATE_WITHOUT_LINK",
        });
        await expect(admin.create({ ...valid, employeesInformedAt: new Date(Date.now() + 86_400_000) }, { workspaceId: DEFAULT_WORKSPACE_ID })).rejects.toBeInstanceOf(
            BusinessRuleError,
        );
    });

    it("échappe les variables dans le HTML, pas le lien", () => {
        const out = renderTemplate(valid.html, { firstName: "<b>Zoé</b>", link: "https://klio.test/p/T?a=1&b=2" }, true);
        expect(out).toBe('<p>Bonjour &lt;b&gt;Zoé&lt;/b&gt;, <a href="https://klio.test/p/T?a=1&b=2">suivre</a></p>');
    });
});

describe("empreintes d'audit", () => {
    it("JSON canonique indépendant de l'ordre des clés", () => {
        expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}');
        expect(payloadDigest({ a: 1, b: 2 })).toBe(payloadDigest({ b: 2, a: 1 }));
        expect(payloadDigest({ a: 1, skip: undefined })).toBe(payloadDigest({ a: 1 }));
    });

    it("feuille sensible à chaque champ", () => {
        const base = { entryId: "e1", kind: "link.blocked", subjectId: "l1", occurredAt: new Date(1_700_000_000_000), payloadDigest: payloadDigest({ x: 1 }) };
        const leaf = computeAuditLeaf(base);
        expect(leaf).toMatch(/^0x[0-9a-f]{64}$/);
        for (const change of [{ entryId: "e2" }, { kind: "link.unblocked" }, { subjectId: "l2" }, { occurredAt: new Date(1) }, { payloadDigest: payloadDigest({ x: 2 }) }]) {
            expect(computeAuditLeaf({ ...base, ...change })).not.toBe(leaf);
        }
    });
});
