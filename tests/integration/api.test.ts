/**
 * Tests d'intégration sur un vrai Postgres + Redis.
 * Ignorés sauf si TEST_DATABASE_URL est défini (base dédiée : elle est vidée à chaque exécution).
 *
 *   TEST_DATABASE_URL=postgresql://klio:klio@127.0.0.1:55432/klio_test REDIS_PORT=56379 bun test tests/integration
 */
import Redis from "ioredis";
import { verifyEvidence } from "../../src/shared/evidence";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import { buildApp } from "../../src/interface/http/app";
import type { IThreatSource, MailMessage } from "../../src/domain/services";
import { RecordingJobs } from "../helpers/fakes";
import { DEFAULT_WORKSPACE_ID } from "../../src/domain/entities/Account";

/** Flux de menaces factice : toute URL sur evil.example est listée. */
const fakeFeed: IThreatSource = {
    name: "feed:test",
    async check(urls) {
        return urls
            .filter((u) => new URL(u).hostname === "evil.example")
            .map(() => ({ source: "feed:test", code: "listed_in_feed", critical: true, score: 100, detail: "listé" }));
    },
};

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "integration-test-admin-key";
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";

describe.skipIf(!TEST_DB)("API (intégration)", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
    const jobs = new RecordingJobs();
    const sent: MailMessage[] = [];
    const auth = { authorization: `Bearer ${ADMIN_KEY}` };
    /** DNS factice : TXT par nom. */
    const txt = new Map<string, string[]>();

    beforeAll(async () => {
        process.env.DATABASE_URL = TEST_DB;
        const env = loadEnv({
            ...process.env,
            DATABASE_URL: TEST_DB,
            NODE_ENV: "test",
            LOG_LEVEL: "silent",
            ADMIN_API_KEY: ADMIN_KEY,
            GEO_PROVIDER: "none",
            PUBLIC_BASE_URL: "https://klio.test",
            KLIO_REGISTRY_ADDRESS: undefined,
            KLIO_REGISTRY_ADMIN_KEY: undefined,
            KLIO_ANCHOR_KEY: undefined,
            KLIO_ANCHOR_SIGNER_URL: undefined,
            KLIO_ANCHOR_ADDRESS: undefined,
            PROTECTED_DOMAINS: "entreprise.fr",
            THREAT_FEEDS: "none",
            DOMAIN_AGE_CHECK: "false",
            SCAN_CACHE_TTL_MINUTES: "0",
            SMTP_URL: "smtp://unused.invalid",
            MAIL_FROM: "verif@entreprise.fr",
            CONSOLE_URL: "https://console.example.com",
            METRICS_TOKEN: "metrics-token-for-tests",
        });
        c = await createContainer(env, {
            jobs,
            registry: null,
            webhookPolicy: { assertAllowed: async () => {} },
            threatSources: [fakeFeed],
            redirectResolver: {
                resolve: async (url) => ({ hops: [{ url, status: 200 }], finalUrl: url, internal: false, error: null }),
            },
            domainAge: null,
            screenshotter: null,
            mailer: { send: async (m) => void sent.push(m) },
            dns: { resolveTxt: async (name) => txt.get(name) ?? [] },
        });
        app = await buildApp(c, { rateLimit: false });
    });

    beforeEach(async () => {
        jobs.jobs.length = 0;
        sent.length = 0;
        txt.clear();
        await c.prisma.$executeRawUnsafe(
            'TRUNCATE "Conversion", "WebhookDelivery", "ClickEvent", "Anchor", "Link", "UrlScan", "SecurityEvent", "AbuseReport", "PhishingCampaign", "AuditEntry", "Membership", "ApiKey", "Invitation", "RevokedSession", "PasswordReset", "User", "SecurityPolicy", "Domain" CASCADE',
        );
        await c.prisma.workspace.deleteMany({ where: { id: { not: DEFAULT_WORKSPACE_ID } } });
    });

    afterAll(async () => {
        await app?.close();
        await c?.close();
    });

    const create = async (body: object) => {
        const res = await app.inject({ method: "POST", url: "/api/links", headers: auth, payload: body });
        expect(res.statusCode).toBe(201);
        return res.json();
    };
    const click = (code: string, ua = DESKTOP) =>
        app.inject({ method: "GET", url: `/${code}`, headers: { "user-agent": ua } });

    it("exige la clé admin sur /api mais pas sur la redirection", async () => {
        expect((await app.inject({ method: "GET", url: "/api/links" })).statusCode).toBe(401);
        await create({ targetUrl: "https://example.com", alias: "open" });
        expect((await click("open")).statusCode).toBe(302);
        expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    });

    it("Redis en panne : les liens redirigent encore, la connexion reste fermée", async () => {
        await create({ targetUrl: "https://example.com", alias: "sans-redis" });
        // Rien n'écoute sur ce port : chaque commande échoue aussitôt.
        const down = new Redis({ host: "127.0.0.1", port: 1, lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0, retryStrategy: () => null });
        down.on("error", () => {});
        const degraded = await buildApp({ ...c, redis: down });
        try {
            const visit = await degraded.inject({ method: "GET", url: "/sans-redis", headers: { "user-agent": DESKTOP } });
            expect(visit.statusCode).toBe(302);
            expect((await degraded.inject({ method: "GET", url: "/api/links", headers: auth })).statusCode).toBe(200);
            expect((await degraded.inject({ method: "GET", url: "/health" })).json()).toMatchObject({ db: true, redis: false });
            // Sans compteur de tentatives, un mot de passe ne doit pas pouvoir être essayé sans limite.
            const login = await degraded.inject({
                method: "POST",
                url: "/api/auth/login",
                headers: { "x-requested-with": "test" },
                payload: { email: "a@entreprise.fr", password: "peu-importe" },
            });
            expect(login.statusCode).toBe(500);
        } finally {
            await degraded.close();
            down.disconnect();
        }
    });

    const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
        app.inject({ method: "POST", url, headers: { "x-requested-with": "test", ...headers }, payload });
    const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers["set-cookie"]).split(";")[0]!;
    const setup = (email: string) => post("/api/auth/setup", { email, name: "Owner", password: "trois-tasses-de-the", adminKey: ADMIN_KEY });

    it("après la déconnexion, l'ancien cookie ne sert plus", async () => {
        const cookie = cookieOf(await setup("out@entreprise.fr"));
        const list = () => app.inject({ method: "GET", url: "/api/links", headers: { cookie } });
        expect((await list()).statusCode).toBe(200);
        await post("/api/auth/logout", {}, { cookie });
        expect((await list()).statusCode).toBe(401);
    });

    it("un premier compte ne peut pas avoir un mot de passe courant", async () => {
        const res = await post("/api/auth/setup", { email: "a@entreprise.fr", name: "Owner", password: "password123456", adminKey: ADMIN_KEY });
        expect(res.json().error.code).toBe("WEAK_PASSWORD");
        expect((await setup("a@entreprise.fr")).statusCode).toBe(201);
    });

    it("le code d'un lien supprimé reste réservé à son workspace", async () => {
        const run = crypto.randomUUID().slice(0, 8);
        const [mine, other] = await Promise.all(["mine", "other"].map((n) => c.prisma.workspace.create({ data: { name: n, slug: `${n}-${run}` } })));
        const add = (workspace: { id: string }, alias: string) =>
            app.inject({ method: "POST", url: "/api/links", headers: { ...auth, "x-klio-workspace": workspace.id }, payload: { targetUrl: "https://example.com/", alias } });
        const remove = (workspace: { id: string }, alias: string) => app.inject({ method: "DELETE", url: `/api/links/${alias}`, headers: { authorization: auth.authorization, "x-klio-workspace": workspace.id } });
        const alias = `promo-${run}`;

        expect((await add(mine!, alias)).statusCode).toBe(201);
        expect((await remove(mine!, alias)).statusCode).toBe(204);
        const taken = await add(other!, alias);
        expect([taken.statusCode, taken.json().error.code]).toEqual([409, "ALIAS_TAKEN"]);
        // Rien n'est resté de l'essai refusé ; l'ancien propriétaire peut le reprendre.
        expect((await app.inject({ method: "GET", url: `/${alias}` })).statusCode).toBe(404);
        expect((await add(mine!, alias)).statusCode).toBe(201);

        // Le workspace disparaît avec ses liens : le code n'est rendu à personne.
        await c.prisma.workspace.delete({ where: { id: mine!.id } });
        expect((await add(other!, alias)).statusCode).toBe(409);
        expect((await add(other!, `free-${run}`)).statusCode).toBe(201);
    });

    it("mot de passe oublié : un lien à usage unique, sans révéler quels comptes existent", async () => {
        const cookie = cookieOf(await setup("oubli@entreprise.fr"));
        sent.length = 0;
        expect((await post("/api/auth/password/forgot", { email: "inconnu@entreprise.fr" })).statusCode).toBe(202);
        expect((await post("/api/auth/password/forgot", { email: "oubli@entreprise.fr" })).statusCode).toBe(202);
        for (let i = 0; i < 50 && !sent.length; i++) await Bun.sleep(20);
        expect(sent.map((m) => m.to)).toEqual(["oubli@entreprise.fr"]);
        const token = new URL(/https:\/\/console\.example\.com\/reset\S+/.exec(sent[0]!.text!)![0]).searchParams.get("token")!;

        // Refusé : le lien reste utilisable.
        for (const password of ["password123456", "oubli-2026!!"]) {
            const weak = await post("/api/auth/password/reset", { token, password });
            expect(weak.json().error.code).toBe("WEAK_PASSWORD");
        }
        const reset = () => post("/api/auth/password/reset", { token, password: "nouveau-mot-de-passe" });
        expect((await reset()).statusCode).toBe(200);
        expect((await reset()).statusCode).toBe(404);
        expect((await app.inject({ method: "GET", url: "/api/links", headers: { cookie } })).statusCode).toBe(401);
        expect((await post("/api/auth/login", { email: "oubli@entreprise.fr", password: "nouveau-mot-de-passe" })).statusCode).toBe(200);
    });

    it("pages visiteurs : signalement par formulaire et en-têtes de sécurité, sans toucher aux redirections", async () => {
        await create({ targetUrl: "https://example.com", alias: "signaler" });
        const form = await app.inject({ method: "GET", url: "/signaler/report" });
        expect(form.statusCode).toBe(200);
        expect(form.headers["content-security-policy"]).toContain("default-src 'none'");
        expect(form.headers["x-frame-options"]).toBe("DENY");
        expect(form.headers["x-content-type-options"]).toBe("nosniff");
        const sentReport = await app.inject({
            method: "POST",
            url: "/signaler/report",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            payload: "reason=phishing&details=faux+site",
        });
        expect(sentReport.statusCode).toBeLessThan(300);
        expect(String(sentReport.headers["content-type"])).toContain("text/html");
        expect(await c.prisma.abuseReport.count()).toBe(1);
        const redirect = await click("signaler");
        expect(redirect.statusCode).toBe(302);
        expect(redirect.headers["referrer-policy"]).toBeUndefined();
    });

    it("la limite de connexion ne compte que les échecs", async () => {
        await setup("limite@entreprise.fr");
        const limited = await buildApp(c);
        await c.redis.del(`klio:login-failures:${c.ipPrivacy.hash("198.51.100.7")}`);
        const login = (password: string) =>
            limited.inject({ method: "POST", url: "/api/auth/login", remoteAddress: "198.51.100.7", payload: { email: "limite@entreprise.fr", password } });
        for (let i = 0; i < 12; i++) expect((await login("trois-tasses-de-the")).statusCode).toBe(200);
        for (let i = 0; i < 10; i++) expect((await login("faux-mot-de-passe")).statusCode).toBe(401);
        expect((await login("trois-tasses-de-the")).statusCode).toBe(429);
    });

    it("ne dépasse jamais maxClicks, même avec 30 clics simultanés", async () => {
        await create({ targetUrl: "https://example.com", alias: "race", maxClicks: 5 });
        const results = await Promise.all(Array.from({ length: 30 }, () => click("race")));
        expect(results.filter((r) => r.statusCode === 302)).toHaveLength(5);
        expect(results.filter((r) => r.statusCode === 410)).toHaveLength(25);

        const link = (await app.inject({ method: "GET", url: "/api/links/race", headers: auth })).json();
        expect(link).toMatchObject({ clickCount: 5, status: "DISABLED", clicksRemaining: 0 });
        expect(await c.prisma.clickEvent.count()).toBe(5);
    });

    it("renvoie 400 (et non 500) sur une requête invalide", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/links",
            headers: auth,
            payload: { targetUrl: "javascript:alert(1)" },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("VALIDATION_ERROR");
    });

    it("supprime vraiment le webhook", async () => {
        const link = await create({ targetUrl: "https://example.com", webhookUrl: "https://hooks.example.com" });
        expect(link.webhookSecret).toStartWith("whsec_");
        const del = await app.inject({ method: "DELETE", url: `/api/links/${link.id}/webhook`, headers: auth });
        expect(del.statusCode).toBe(204);
        const after = (await app.inject({ method: "GET", url: `/api/links/${link.id}`, headers: auth })).json();
        expect(after).toMatchObject({ webhookUrl: null, webhookConfigured: false });
    });

    it("API pour intégrateurs : /api/v1, Idempotency-Key, métriques", async () => {
        const v1 = await app.inject({ method: "GET", url: "/api/v1/links?limit=5", headers: auth });
        expect(v1.statusCode).toBe(200);
        expect(v1.headers["klio-api-version"]).toBe("1");

        const post = (body: object, key: string) =>
            app.inject({ method: "POST", url: "/api/v1/links", headers: { ...auth, "idempotency-key": key }, payload: body });
        // Clé unique par exécution : Redis la garde 24 h, au-delà du TRUNCATE de la base.
        const key = `order-${crypto.randomUUID()}`;
        const first = await post({ targetUrl: "https://example.com/idem" }, key);
        const again = await post({ targetUrl: "https://example.com/idem" }, key);
        expect(first.statusCode).toBe(201);
        expect(again.statusCode).toBe(201);
        expect(again.headers["idempotent-replayed"]).toBe("true");
        expect(again.json().id).toBe(first.json().id);
        expect(await c.prisma.link.count({ where: { targetUrl: "https://example.com/idem" } })).toBe(1);
        expect((await post({ targetUrl: "https://example.com/other" }, key)).statusCode).toBe(422);
        expect((await post({ targetUrl: "https://example.com/x" }, "bad key")).statusCode).toBe(400);

        expect((await app.inject({ method: "GET", url: "/metrics" })).statusCode).toBe(401);
        const metrics = await app.inject({ method: "GET", url: "/metrics", headers: { authorization: "Bearer metrics-token-for-tests" } });
        expect(metrics.statusCode).toBe(200);
        expect(metrics.body).toContain('klio_http_requests_total{method="POST",route="/api/links",status="201"}');
        expect(metrics.body).toContain("klio_http_request_duration_seconds_bucket");
    });

    it("webhooks : file des échecs du workspace, fiabilité, relance groupée", async () => {
        const link = await create({ targetUrl: "https://example.com/hooked", webhookUrl: "https://hooks.example.com", alias: "hooked" });
        const base = { linkId: link.id, clickId: null, event: "webhook.test", payload: { id: "p", type: "webhook.test", createdAt: new Date().toISOString(), data: {} } };
        await c.prisma.webhookDelivery.createMany({
            data: [
                { ...base, id: crypto.randomUUID(), status: "FAILED", attempts: 8, lastStatusCode: 500, lastError: "HTTP 500" },
                { ...base, id: crypto.randomUUID(), status: "DELIVERED", attempts: 2, deliveredAt: new Date() },
                { ...base, id: crypto.randomUUID(), status: "DELIVERED", attempts: 1, deliveredAt: new Date() },
            ],
        });
        const dead = (await app.inject({ method: "GET", url: "/api/webhooks/deliveries?status=FAILED", headers: auth })).json();
        expect(dead.items).toHaveLength(1);
        expect(dead.items[0]).toMatchObject({ linkCode: "hooked", status: "FAILED", lastError: "HTTP 500" });

        const rel = (await app.inject({ method: "GET", url: "/api/webhooks/reliability?days=7", headers: auth })).json();
        expect(rel).toMatchObject({ total: 3, delivered: 2, failed: 1, avgAttempts: 1.5, failingLinks: [{ code: "hooked", failed: 1 }] });
        expect(rel.successRate).toBeCloseTo(2 / 3);

        jobs.jobs.length = 0;
        const retry = await app.inject({ method: "POST", url: "/api/webhooks/deliveries/retry-failed", headers: auth, payload: {} });
        expect(retry.statusCode).toBe(202);
        expect(retry.json<{ queued: number }>()).toEqual({ queued: 1 });
        expect(jobs.jobs.filter((j) => j.name === "webhook.deliver")).toHaveLength(1);
        expect((await app.inject({ method: "GET", url: "/api/webhooks/deliveries?status=FAILED", headers: auth })).json().items).toHaveLength(0);
    });

    it("domaines personnalisés : vérification DNS, liens, isolation des hôtes", async () => {
        const json = (r: { json(): unknown }) => r.json() as Record<string, any>;
        const added = await app.inject({ method: "POST", url: "/api/domains", headers: auth, payload: { hostname: "Go.Acme-Corp.com", rootRedirectUrl: "https://acme-corp.com/" } });
        expect(added.statusCode).toBe(201);
        const domain = json(added);
        expect(domain).toMatchObject({ hostname: "go.acme-corp.com", verified: false, dns: { txt: { name: "_klio.go.acme-corp.com" }, cname: { target: "klio.test" } } });

        // Non vérifié : refusé sur un lien, pas de certificat.
        expect((await app.inject({ method: "POST", url: "/api/links", headers: auth, payload: { targetUrl: "https://acme-corp.com/promo", domain: "go.acme-corp.com" } })).statusCode).toBe(422);
        expect((await app.inject({ method: "GET", url: "/.well-known/klio/domain-check?domain=go.acme-corp.com" })).statusCode).toBe(404);

        txt.set("_klio.go.acme-corp.com", [domain.dns.txt.value]);
        expect(json(await app.inject({ method: "POST", url: `/api/domains/${domain.id}/verify`, headers: auth }))).toMatchObject({ verified: true });
        expect((await app.inject({ method: "GET", url: "/.well-known/klio/domain-check?domain=go.acme-corp.com" })).statusCode).toBe(200);

        const branded = await create({ targetUrl: "https://acme-corp.com/promo", alias: "promo", domain: "go.acme-corp.com" });
        expect(branded).toMatchObject({ domain: "go.acme-corp.com", shortUrl: "https://go.acme-corp.com/promo", qrUrl: "https://klio.test/promo/qr" });
        await create({ targetUrl: "https://example.com/", alias: "plain1" });

        const onDomain = (url: string) => app.inject({ method: "GET", url, headers: { host: "go.acme-corp.com", "user-agent": DESKTOP } });
        expect((await onDomain("/promo")).statusCode).toBe(302);
        expect((await onDomain("/promo")).headers.location).toBe("https://acme-corp.com/promo");
        // Un lien sans ce domaine, l'API, la console : rien sur le domaine du client.
        expect((await onDomain("/plain1")).statusCode).toBe(404);
        expect((await app.inject({ method: "GET", url: "/api/links", headers: { host: "go.acme-corp.com", ...auth } })).statusCode).toBe(404);
        expect((await onDomain("/verify/promo")).statusCode).toBe(404);
        expect((await onDomain("/")).headers.location).toBe("https://acme-corp.com/");
        expect((await onDomain("/promo/qr")).statusCode).toBe(200);
        // Secours : le lien reste joignable sur l'hôte principal.
        expect((await click("promo")).statusCode).toBe(302);

        // Un autre workspace ne peut pas s'en servir ; supprimer un domaine utilisé : 409.
        const ws = json(await app.inject({ method: "POST", url: "/api/workspaces", headers: auth, payload: { name: "Other" } }));
        const other = { ...auth, "x-klio-workspace": ws.id };
        expect((await app.inject({ method: "POST", url: "/api/links", headers: other, payload: { targetUrl: "https://x.example/", domain: "go.acme-corp.com" } })).statusCode).toBe(422);
        expect(json(await app.inject({ method: "GET", url: "/api/domains", headers: other })).items).toEqual([]);
        expect((await app.inject({ method: "DELETE", url: `/api/domains/${domain.id}`, headers: auth })).statusCode).toBe(409);

        // Retour à l'hôte principal, puis suppression.
        const moved = await app.inject({ method: "PATCH", url: "/api/links/promo", headers: auth, payload: { domain: null } });
        expect(json(moved)).toMatchObject({ domain: null, shortUrl: "https://klio.test/promo" });
        expect((await app.inject({ method: "DELETE", url: `/api/domains/${domain.id}`, headers: auth })).statusCode).toBe(204);
    });

    it("trace, enrichit, compte et exporte les clics", async () => {
        await create({ targetUrl: "https://example.com", alias: "stats", webhookUrl: "https://hooks.example.com" });
        await click("stats");
        await click("stats");
        await click("stats", "Googlebot/2.1 (+http://www.google.com/bot.html)");

        for (const job of jobs.jobs.filter((j) => j.name === "click.process")) {
            await c.useCases.processClick.execute(job.payload as { clickId: string; ip: string });
        }
        const events = (await c.prisma.webhookDelivery.findMany()).map((d) => d.event);
        expect(events).toEqual(["click.created", "click.created"]);

        const stats = (await app.inject({ method: "GET", url: "/api/links/stats/stats", headers: auth })).json();
        expect(stats.summary).toMatchObject({ clicks: 2, uniqueVisitors: 1, botClicks: 1 });
        expect(stats.breakdowns.browser).toEqual([{ value: "Chrome", clicks: 2 }]);

        const withBots = (
            await app.inject({ method: "GET", url: "/api/links/stats/clicks?includeBots=true", headers: auth })
        ).json();
        expect(withBots.items).toHaveLength(3);

        const csv = await app.inject({ method: "GET", url: `/api/links/stats/clicks.csv?api_key=${ADMIN_KEY}` });
        expect(csv.statusCode).toBe(200);
        expect(csv.body.trim().split("\n")).toHaveLength(3); // en-tête + 2 clics humains
    });

    it("ancre les clics et fournit des preuves vérifiables", async () => {
        await create({ targetUrl: "https://example.com", alias: "proof", publicStats: true });
        for (let i = 0; i < 5; i++) await click("proof");
        for (const job of jobs.jobs) {
            await c.useCases.processClick.execute(job.payload as { clickId: string; ip: string });
        }

        const later = new Date(Date.now() + 5 * 60_000);
        const result = await c.useCases.runAnchoring.execute(later);
        // 5 clics + le journal : les analyses de sécurité (cache désactivé ici : une par clic et
        // une à la création) et la création du lien (historique).
        expect(result.created?.leafCount).toBe(5 + result.created!.auditCount);
        expect(result.created?.auditCount).toBe(7);

        const report = (await app.inject({ method: "GET", url: "/verify/proof/report.json" })).json();
        expect(report.totals).toMatchObject({ clicks: 5, anchoredClicks: 5 });

        for (const item of report.clicks) {
            const res = await app.inject({
                method: "POST",
                url: "/verify",
                payload: { root: report.anchors[0].merkleRoot, leaf: item.leaf, proof: item.proof },
            });
            expect(res.json() as unknown).toEqual({ validProof: true, onChain: null });
        }

        const proof = (
            await app.inject({ method: "GET", url: `/api/clicks/${report.clicks[0].clickId}/proof`, headers: auth })
        ).json();
        expect(proof).toMatchObject({ dataIntact: true, validProof: true });

        // Un lien sans publicStats n'expose rien.
        await create({ targetUrl: "https://example.com", alias: "private" });
        expect((await app.inject({ method: "GET", url: "/verify/private/report.json" })).statusCode).toBe(404);
    });

    it("rapport de preuves : historique et clics vérifiables, altération détectée", async () => {
        const link = await create({ targetUrl: "https://example.com/before", alias: "evidence" });
        await app.inject({ method: "PATCH", url: "/api/links/evidence", headers: auth, payload: { targetUrl: "https://example.com/after" } });
        for (let i = 0; i < 3; i++) await click("evidence");
        for (const job of jobs.jobs.filter((j) => j.name === "click.process")) {
            await c.useCases.processClick.execute(job.payload as { clickId: string; ip: string });
        }
        await c.useCases.runAnchoring.execute(new Date(Date.now() + 5 * 60_000));
        await click("evidence");

        const get = async (query = "") => (await app.inject({ method: "GET", url: `/api/links/evidence/evidence${query}`, headers: auth }));
        const report = (await get()).json();
        expect(report).toMatchObject({
            format: "klio-evidence/v1",
            link: { code: "evidence", targetUrl: "https://example.com/after" },
            registry: null,
            summary: { clicks: 4, truncated: false, altered: 0, pending: 1, batchesOnChain: 0 },
        });
        expect(report.history.map((e: { kind: string }) => e.kind)).toEqual(["link.created", "link.updated"]);
        expect(report.anchors.every((a: { batchIntact: boolean; onChain: null }) => a.batchIntact && a.onChain === null)).toBe(true);
        // Le fichier se revérifie seul.
        expect(verifyEvidence(report)).toMatchObject({ intact: report.summary.intact, altered: 0, pending: 1 });
        expect(JSON.stringify(report)).not.toContain("127.0.0.1");

        await c.prisma.clickEvent.update({ where: { id: report.clicks[0].clickId }, data: { countryCode: "ZZ" } });
        const tampered = (await get()).json();
        expect(tampered.summary.altered).toBe(1);
        expect(tampered.clicks[0].verdict).toBe("altered");
        expect((await get(`?to=${new Date(0).toISOString()}`)).json().summary.clicks).toBe(0);

        const other = await c.prisma.workspace.create({ data: { name: "Other evidence", slug: `other-evidence-${link.id.slice(0, 8)}` } });
        const hidden = await app.inject({ method: "GET", url: "/api/links/evidence/evidence", headers: { ...auth, "x-klio-workspace": other.id } });
        expect(hidden.statusCode).toBe(404);
        await c.prisma.workspace.delete({ where: { id: other.id } });
    });

    it("journalise les décisions de sécurité, les ancre et détecte toute modification", async () => {
        const link = await create({ targetUrl: "https://example.com", alias: "audited" });
        const blocked = await app.inject({
            method: "PATCH",
            url: `/api/links/${link.id}`,
            headers: auth,
            payload: { status: "BLOCKED" },
        });
        expect(blocked.statusCode).toBe(200);

        const log = (await app.inject({ method: "GET", url: `/api/audit?subjectId=${link.id}`, headers: auth })).json();
        // Historique du lien (le plus récent d'abord) : création, modification, blocage.
        expect(log.items.map((e: { kind: string }) => e.kind).sort()).toEqual(["link.blocked", "link.created", "link.updated"]);
        const entry = log.items.find((e: { kind: string }) => e.kind === "link.blocked");
        expect(entry.anchored).toBe(false);
        const early = await app.inject({ method: "GET", url: `/api/audit/${entry.id}/proof`, headers: auth });
        expect(early.json() as unknown).toMatchObject({ error: { code: "NOT_ANCHORED_YET" } });

        const anchored = await c.useCases.runAnchoring.execute(new Date(Date.now() + 5 * 60_000));
        expect(anchored.created?.auditCount).toBe(4); // analyse à la création, création, modification, blocage manuel

        const proof = (await app.inject({ method: "GET", url: `/api/audit/${entry.id}/proof`, headers: auth })).json();
        expect(proof).toMatchObject({ payloadIntact: true, entryIntact: true, validProof: true, onChain: null });
        expect(proof.entry.payload).toMatchObject({ reason: "manual", code: "audited" });
        const verify = await app.inject({
            method: "POST",
            url: "/verify",
            payload: { root: proof.root, leaf: proof.leaf, proof: proof.proof },
        });
        expect(verify.json() as unknown).toEqual({ validProof: true, onChain: null });

        // Quelqu'un réécrit l'historique en base : la preuve le signale.
        await c.prisma.auditEntry.update({ where: { id: entry.id }, data: { payload: { reason: "abuse_confirmed" } } });
        const tampered = (await app.inject({ method: "GET", url: `/api/audit/${entry.id}/proof`, headers: auth })).json();
        expect(tampered).toMatchObject({ payloadIntact: false, validProof: true });
        await c.prisma.auditEntry.update({ where: { id: entry.id }, data: { occurredAt: new Date(0) } });
        const moved = (await app.inject({ method: "GET", url: `/api/audit/${entry.id}/proof`, headers: auth })).json();
        expect(moved.entryIntact).toBe(false);
    });

    it("console web : connexion par cookie, CSRF, déconnexion", async () => {
        const bad = await app.inject({ method: "POST", url: "/api/auth/login", payload: { apiKey: "nope" } });
        expect(bad.statusCode).toBe(401);
        const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { apiKey: ADMIN_KEY } });
        const setCookie = String(login.headers["set-cookie"]);
        expect(setCookie).toContain("HttpOnly");
        expect(setCookie).toContain("SameSite=Strict");
        const cookie = setCookie.split(";")[0]!;

        expect((await app.inject({ method: "GET", url: "/api/auth/session", headers: { cookie } })).json() as unknown).toMatchObject({ required: true, authenticated: true, method: "admin", superAdmin: true });
        expect((await app.inject({ method: "GET", url: "/api/links", headers: { cookie } })).statusCode).toBe(200);
        const payload = { targetUrl: "https://example.com" };
        expect((await app.inject({ method: "POST", url: "/api/links", headers: { cookie }, payload })).statusCode).toBe(403);
        expect((await app.inject({ method: "POST", url: "/api/links", headers: { cookie, "x-requested-with": "klio" }, payload })).statusCode).toBe(201);

        const out = await app.inject({ method: "POST", url: "/api/auth/logout" });
        expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
    });

    it("multi-tenant : premier compte, invitation, clés d'API, isolation entre workspaces", async () => {
        const json = (r: { json(): unknown }) => r.json() as Record<string, any>;
        const status0 = json(await app.inject({ method: "GET", url: "/api/auth/session" }));
        expect(status0).toMatchObject({ required: true, authenticated: false, setupRequired: true, setupNeedsAdminKey: true });

        // Premier compte : super-admin, owner du workspace par défaut.
        const setup = await app.inject({
            method: "POST",
            url: "/api/auth/setup",
            payload: { email: "Owner@Example.com", name: "Owner", password: "correct horse battery", adminKey: ADMIN_KEY },
        });
        expect(setup.statusCode).toBe(201);
        const ownerCookie = String(setup.headers["set-cookie"]).split(";")[0]!;
        const owner = { cookie: ownerCookie, "x-requested-with": "klio" };
        const session = json(await app.inject({ method: "GET", url: "/api/auth/session", headers: { cookie: ownerCookie } }));
        expect(session).toMatchObject({ method: "user", superAdmin: true, user: { email: "owner@example.com" } });
        expect(session.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["default"]);

        // Second workspace, avec son lien.
        const ws = json(await app.inject({ method: "POST", url: "/api/workspaces", headers: owner, payload: { name: "Acme Corp" } }));
        expect(ws).toMatchObject({ slug: "acme-corp", role: "OWNER" });
        const inAcme = { ...owner, "x-klio-workspace": ws.id };
        const acmeLink = json(await app.inject({ method: "POST", url: "/api/links", headers: inAcme, payload: { targetUrl: "https://acme.example/", alias: "acme1" } }));
        const defaultLink = json(await app.inject({ method: "POST", url: "/api/links", headers: auth, payload: { targetUrl: "https://example.com/", alias: "dflt1" } }));
        await app.inject({ method: "GET", url: "/acme1", headers: { "user-agent": DESKTOP } });

        // Clé d'API VIEWER d'Acme : lecture d'Acme seulement.
        const created = await app.inject({ method: "POST", url: "/api/workspace/api-keys", headers: inAcme, payload: { name: "dashboard", role: "VIEWER" } });
        expect(created.statusCode).toBe(201);
        const { key, id: keyId } = json(created);
        const viewer = { authorization: `Bearer ${key}` };
        const listed = json(await app.inject({ method: "GET", url: "/api/links", headers: viewer }));
        expect(listed.items.map((l: { code: string }) => l.code)).toEqual(["acme1"]);
        const overview = json(await app.inject({ method: "GET", url: "/api/overview", headers: viewer }));
        expect(overview.links.total).toBe(1);
        expect(overview.topLinks.map((l: { code: string }) => l.code)).toEqual(["acme1"]);
        expect((await app.inject({ method: "POST", url: "/api/links", headers: viewer, payload: { targetUrl: "https://x.example/" } })).statusCode).toBe(403);
        expect((await app.inject({ method: "GET", url: "/api/workspace/api-keys", headers: viewer })).statusCode).toBe(403);
        expect((await app.inject({ method: "POST", url: "/api/anchors/run", headers: viewer })).statusCode).toBe(403);

        // Rien d'un autre workspace n'est visible : 404, ni par id, ni par code.
        for (const url of [`/api/links/${defaultLink.id}`, "/api/links/dflt1", "/api/links/dflt1/stats", "/api/links/dflt1/clicks"]) {
            expect((await app.inject({ method: "GET", url, headers: viewer })).statusCode).toBe(404);
        }
        expect((await app.inject({ method: "GET", url: `/api/links/${acmeLink.id}`, headers: auth })).statusCode).toBe(404);
        expect((await app.inject({ method: "GET", url: "/api/links", headers: { ...viewer, "x-klio-workspace": "default" } })).statusCode).toBe(403);
        expect((await app.inject({ method: "DELETE", url: "/api/links/acme1", headers: auth })).statusCode).toBe(404);
        // La clé admin peut viser Acme explicitement.
        expect((await app.inject({ method: "GET", url: "/api/links/acme1", headers: { ...auth, "x-klio-workspace": "acme-corp" } })).statusCode).toBe(200);

        // Invitation : nouveau membre d'Acme seulement.
        const invite = json(await app.inject({ method: "POST", url: "/api/workspace/invitations", headers: inAcme, payload: { email: "dev@acme.example", role: "MEMBER" } }));
        expect(invite.emailed).toBe(true);
        const resent = json(await app.inject({ method: "POST", url: `/api/workspace/invitations/${invite.id}/resend`, headers: inAcme }));
        expect(resent).toMatchObject({ id: invite.id, emailed: true });
        expect(sent.map((m) => m.to)).toEqual(["dev@acme.example", "dev@acme.example"]);
        expect(sent[1]!.text).toContain(`https://console.example.com/invite?token=${resent.token}`);
        const accepted = await app.inject({ method: "POST", url: "/api/auth/invitations/accept", payload: { token: resent.token, name: "Dev", password: "another long password" } });
        expect(accepted.statusCode).toBe(200);
        expect(json(accepted).workspaceId).toBe(ws.id);
        const dev = { cookie: String(accepted.headers["set-cookie"]).split(";")[0]!, "x-requested-with": "klio" };
        expect(json(await app.inject({ method: "GET", url: "/api/links", headers: dev })).items).toHaveLength(1);
        expect((await app.inject({ method: "GET", url: "/api/links", headers: { ...dev, "x-klio-workspace": "default" } })).statusCode).toBe(404);
        expect((await app.inject({ method: "POST", url: "/api/workspace/invitations", headers: dev, payload: { email: "x@acme.example" } })).statusCode).toBe(403);
        const members = json(await app.inject({ method: "GET", url: "/api/workspace/members", headers: inAcme }));
        expect(members.items.map((m: { email: string; role: string }) => `${m.email}:${m.role}`).sort()).toEqual(["dev@acme.example:MEMBER", "owner@example.com:OWNER"]);

        // Connexion par mot de passe ; clé révoquée refusée.
        const bad = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "dev@acme.example", password: "wrong password!" } });
        expect(bad.statusCode).toBe(401);
        const good = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "DEV@acme.example", password: "another long password" } });
        expect(good.statusCode).toBe(200);
        expect((await app.inject({ method: "DELETE", url: `/api/workspace/api-keys/${keyId}`, headers: inAcme })).statusCode).toBe(204);
        expect((await app.inject({ method: "GET", url: "/api/links", headers: viewer })).statusCode).toBe(401);
    });

    it("console : tableau de bord global, signalements, registre, flux (schémas de réponse)", async () => {
        const created = await app.inject({ method: "POST", url: "/api/links", headers: auth, payload: { targetUrl: "https://example.com/overview", alias: "overview1" } });
        expect(created.statusCode).toBe(201);
        await app.inject({ method: "GET", url: "/overview1", headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/120" } });

        const overview = await app.inject({ method: "GET", url: "/api/overview?limit=5", headers: auth });
        expect(overview.statusCode).toBe(200);
        const body = overview.json() as { summary: { clicks: number }; links: { total: number; active: number }; topLinks: { code: string }[]; timeseries: unknown[] };
        expect(body.summary.clicks).toBeGreaterThanOrEqual(1);
        expect(body.links.active).toBeGreaterThanOrEqual(1);
        expect(body.topLinks.map((l) => l.code)).toContain("overview1");
        expect(body.timeseries.length).toBeGreaterThan(0);

        const report = await app.inject({ method: "POST", url: "/overview1/report", payload: { reason: "phishing", contact: "someone@example.com" } });
        expect(report.statusCode).toBeLessThan(300);
        const reports = await app.inject({ method: "GET", url: "/api/abuse-reports?status=OPEN", headers: auth });
        expect(reports.statusCode).toBe(200);
        const item = (reports.json() as { items: Record<string, unknown>[] }).items[0]!;
        // Ni empreinte d'IP ni contact du signaleur dans la console.
        expect(item).not.toHaveProperty("ipHash");
        expect(item).not.toHaveProperty("contact");
        expect(item.linkCode).toBe("overview1");

        expect((await app.inject({ method: "GET", url: "/api/security/registry", headers: auth })).json() as unknown).toEqual({ configured: false });
        expect((await app.inject({ method: "GET", url: "/api/security/feeds", headers: auth })).statusCode).toBe(200);
        expect((await app.inject({ method: "GET", url: "/api/anchors", headers: auth })).statusCode).toBe(200);
    });

    it("analyse groupée pour les passerelles mail (rspamd)", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/check/batch",
            headers: auth,
            payload: { urls: ["https://evil.example/x", "https://example.com/", "https://example.com/", "mailto:a@b.c"] },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { verdict: string; score: number; errors: number; results: { url: string; verdict: string }[] };
        expect(body).toMatchObject({ verdict: "BLOCK", score: 100, errors: 0 });
        expect(body.results.map((r) => [r.url, r.verdict])).toEqual([
            ["https://evil.example/x", "BLOCK"],
            ["https://example.com/", "ALLOW"],
        ]);
        expect((await app.inject({ method: "POST", url: "/api/check/batch", payload: { urls: ["https://a.b"] } })).statusCode).toBe(401);
    });

    it("attribue une conversion au clic (idempotent sur externalId)", async () => {
        await create({ targetUrl: "https://shop.example.com", alias: "shop", trackConversions: true });
        const res = await click("shop");
        const clickId = new URL(res.headers.location as string).searchParams.get("klio_id");
        expect(clickId).toBeTruthy();

        const payload = { clickId, type: "SALE", amount: 4990, currency: "eur", externalId: "order-42" };
        const first = await app.inject({ method: "POST", url: "/api/track/conversion", headers: auth, payload });
        const again = await app.inject({ method: "POST", url: "/api/track/conversion", headers: auth, payload });
        expect([first.statusCode, again.statusCode]).toEqual([201, 200]);

        const stats = (await app.inject({ method: "GET", url: "/api/links/shop/stats", headers: auth })).json();
        expect(stats.conversions).toMatchObject({ sales: 1, saleRate: 1 });
        expect(stats.conversions.totals).toEqual([{ type: "SALE", currency: "EUR", count: 1, amount: 4990 }]);
    });

    it("expire les liens échus via la maintenance", async () => {
        const link = await create({
            targetUrl: "https://example.com",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        await c.useCases.runMaintenance.execute(new Date(Date.now() + 120_000));
        const after = (await app.inject({ method: "GET", url: `/api/links/${link.id}`, headers: auth })).json();
        expect(after.status).toBe("EXPIRED");
    });
    // --- Sécurité -------------------------------------------------------------------------

    it("refuse de créer un lien vers une destination listée, accepte une imitation avec avertissement au clic", async () => {
        const bad = await app.inject({ method: "POST", url: "/api/links", headers: auth, payload: { targetUrl: "https://evil.example/x" } });
        expect(bad.statusCode).toBe(422);
        expect(bad.json().error.code).toBe("UNSAFE_URL");

        const link = await create({ targetUrl: "https://entreprise-paiement.com/", alias: "suspect" });
        expect(link.security.riskScore).toBeGreaterThanOrEqual(30);
        const warned = await click("suspect");
        expect(warned.statusCode).toBe(200);
        const continueUrl = /href="([^"]+klio_ack[^"]+)"/.exec(warned.body)![1]!.replace(/&amp;/g, "&");
        const passed = await app.inject({ method: "GET", url: continueUrl, headers: { "user-agent": DESKTOP } });
        expect(passed.statusCode).toBe(302);
        expect(passed.headers.location).toBe("https://entreprise-paiement.com/");

        const events = (await app.inject({ method: "GET", url: "/api/security/events", headers: auth })).json();
        expect(events.items.map((e: { action: string }) => e.action).sort()).toEqual(["BYPASSED", "WARNED"]);
        expect((await app.inject({ method: "GET", url: "/api/links/suspect", headers: auth })).json().clickCount).toBe(1);
    });

    it("bloque au clic un lien devenu dangereux et le désactive", async () => {
        await create({ targetUrl: "https://example.com/", alias: "devenu" });
        await c.prisma.link.update({ where: { code: "devenu" }, data: { targetUrl: "https://evil.example/kit" } });
        const res = await click("devenu");
        expect(res.statusCode).toBe(403);
        const link = (await app.inject({ method: "GET", url: "/api/links/devenu", headers: auth })).json();
        expect(link).toMatchObject({ status: "BLOCKED", security: { blockedReason: "dangerous_destination" } });
        expect((await click("devenu")).statusCode).toBe(403);

        // Déblocage manuel : la raison est effacée.
        const unblocked = await app.inject({
            method: "PATCH",
            url: "/api/links/devenu",
            headers: auth,
            payload: { status: "ACTIVE", targetUrl: "https://example.com/" },
        });
        expect(unblocked.json()).toMatchObject({ status: "ACTIVE", security: { blockedReason: null } });
    });

    it("politique de sécurité du workspace : listes, MONITOR, surcharge par lien, rôles", async () => {
        const policyUrl = "/api/workspace/security-policy";
        expect((await app.inject({ method: "GET", url: policyUrl, headers: auth })).json()).toMatchObject({
            mode: "PROTECT",
            inherited: true,
            serverDefault: "PROTECT",
        });

        // Liste noire du client : blocage au clic, même pour une destination saine ailleurs.
        await create({ targetUrl: "https://pay.client-blocked.example/", alias: "wsblock" });
        const put = await app.inject({
            method: "PUT",
            url: policyUrl,
            headers: auth,
            payload: { mode: "PROTECT", blocklist: ["https://Client-Blocked.example/"] },
        });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toMatchObject({ inherited: false, blocklist: ["client-blocked.example"] });
        expect((await click("wsblock")).statusCode).toBe(403);
        // … et refus dès la création ou la modification d'un lien vers ce domaine.
        const refused = await app.inject({ method: "POST", url: "/api/links", headers: auth, payload: { targetUrl: "https://shop.client-blocked.example/x" } });
        expect(refused.statusCode).toBe(422);
        expect(refused.json().error.code).toBe("BLOCKED_DOMAIN");
        await create({ targetUrl: "https://example.com/ok", alias: "wsfine" });
        const moved = await app.inject({ method: "PATCH", url: "/api/links/wsfine", headers: auth, payload: { targetUrl: "https://client-blocked.example/" } });
        expect(moved.statusCode).toBe(422);

        // MONITOR : le visiteur passe, l'événement est journalisé, le lien reste actif.
        await app.inject({ method: "PUT", url: policyUrl, headers: auth, payload: { mode: "MONITOR" } });
        await create({ targetUrl: "https://example.com/", alias: "watched" });
        await c.prisma.link.update({ where: { code: "watched" }, data: { targetUrl: "https://evil.example/kit" } });
        expect((await click("watched")).statusCode).toBe(302);
        const events = (await app.inject({ method: "GET", url: "/api/security/events?action=MONITORED", headers: auth })).json();
        expect(events.items.map((e: { url: string }) => e.url)).toEqual(["https://evil.example/kit"]);
        expect((await app.inject({ method: "GET", url: "/api/links/watched", headers: auth })).json().status).toBe("ACTIVE");

        // Surcharge par lien : STRICT sur ce lien malgré le workspace en MONITOR.
        const strict = await app.inject({ method: "PATCH", url: "/api/links/watched", headers: auth, payload: { securityMode: "STRICT" } });
        expect(strict.json()).toMatchObject({ securityMode: "STRICT" });
        expect((await click("watched")).statusCode).toBe(403);

        // Un MEMBER ne baisse ni ne relève la protection.
        const key = (await app.inject({ method: "POST", url: "/api/workspace/api-keys", headers: auth, payload: { name: "ci", role: "MEMBER" } })).json().key;
        const member = { authorization: `Bearer ${key}` };
        expect((await app.inject({ method: "PUT", url: policyUrl, headers: member, payload: { mode: "OFF" } })).statusCode).toBe(403);
        expect((await app.inject({ method: "POST", url: "/api/links", headers: member, payload: { targetUrl: "https://a.example/", securityMode: "OFF" } })).statusCode).toBe(403);
        expect((await app.inject({ method: "PATCH", url: "/api/links/wsblock", headers: member, payload: { title: "ok" } })).statusCode).toBe(200);

        // Chaque changement est au journal d'audit.
        const audit = (await app.inject({ method: "GET", url: "/api/audit?kind=policy.changed", headers: auth })).json();
        expect(audit.items.map((e: { kind: string }) => e.kind)).toEqual(Array(3).fill("policy.changed"));
        expect(audit.items.map((e: { subjectType: string }) => e.subjectType).sort()).toEqual(["link", "workspace", "workspace"]);

        // Remet le réglage du serveur pour les tests suivants (cache de 30 s).
        await app.inject({ method: "PUT", url: policyUrl, headers: auth, payload: { mode: "PROTECT" } });
    });

    it("vérificateur, liens protégés et réécriture d'e-mail", async () => {
        const check = await app.inject({
            method: "POST",
            url: "/api/check",
            headers: auth,
            payload: { url: "https://entrepr1se.fr/login", screenshot: false },
        });
        expect(check.statusCode).toBe(200);
        expect(check.json()).toMatchObject({ verdict: "BLOCK", screenshotUrl: null });
        expect(check.json().signals.map((s: { code: string }) => s.code)).toContain("homograph");

        const raw = "From: a@ext.example\r\nSubject: test\r\nContent-Type: text/plain\r\n\r\nPayez sur https://evil.example/pay et lisez https://intranet.entreprise.fr/rh\r\n";
        const rewritten = await app.inject({
            method: "POST",
            url: "/api/mail/rewrite",
            headers: { ...auth, "content-type": "message/rfc822" },
            payload: raw,
        });
        expect(rewritten.statusCode).toBe(200);
        expect(rewritten.headers["x-klio-rewritten"]).toBe("1");
        const body = Buffer.from(/\r\n\r\n([\s\S]*)$/.exec(rewritten.body)![1]!, "base64").toString("utf8");
        expect(body).toContain("https://intranet.entreprise.fr/rh");
        const safeUrl = /https:\/\/klio\.test(\/s\/\S+)/.exec(body)![1]!;

        const blocked = await app.inject({ method: "GET", url: safeUrl, headers: { "user-agent": DESKTOP } });
        expect(blocked.statusCode).toBe(403);
        expect(blocked.body).toContain("Link blocked");
        const ok = (await app.inject({ method: "POST", url: "/api/safe-links", headers: auth, payload: { urls: ["https://example.com/a"] } })).json();
        const redirect = await app.inject({ method: "GET", url: ok.links[0].safeUrl.replace("https://klio.test", ""), headers: { "user-agent": DESKTOP } });
        expect(redirect.statusCode).toBe(302);
        expect(redirect.headers.location).toBe("https://example.com/a");
        expect((await app.inject({ method: "GET", url: "/s/AAAAAAAAAAAA.forged" })).statusCode).toBe(404);
    });

    it("signalements d'abus : un par visiteur, puis analyse en file", async () => {
        await create({ targetUrl: "https://example.com/", alias: "signale" });
        const report = () =>
            app.inject({ method: "POST", url: "/signale/report", payload: { reason: "phishing", details: "faux site" } });
        expect((await report()).statusCode).toBe(202);
        expect((await report()).statusCode).toBe(200);
        expect(jobs.jobs.filter((j) => j.name === "link.scan")).toHaveLength(1);
        const reports = (await app.inject({ method: "GET", url: "/api/abuse-reports?status=OPEN", headers: auth })).json();
        expect(reports.items).toHaveLength(1);
        const resolved = await app.inject({
            method: "POST",
            url: `/api/abuse-reports/${reports.items[0].id}/resolve`,
            headers: auth,
            payload: { action: "block" },
        });
        expect(resolved.json() as unknown).toEqual({ resolved: 1 });
        expect((await click("signale")).statusCode).toBe(403);
    });

    it("campagne de sensibilisation : envoi, clic, signalement, statistiques agrégées", async () => {
        const created = await app.inject({
            method: "POST",
            url: "/api/campaigns",
            headers: auth,
            payload: {
                name: "Colis T4",
                subject: "Votre colis {{firstName}}",
                fromName: "Livraison",
                fromEmail: "colis@exercice.example",
                html: '<p>Bonjour {{firstName}}, <a href="{{link}}">suivre le colis</a>{{trackingPixel}}</p>',
                authorizedBy: "RSSI",
                employeesInformedAt: new Date(Date.now() - 7 * 86_400_000).toISOString(),
            },
        });
        expect(created.statusCode).toBe(201);
        const id = created.json().id;
        await app.inject({
            method: "POST",
            url: `/api/campaigns/${id}/targets`,
            headers: auth,
            payload: {
                targets: [
                    { email: "ana@entreprise.fr", firstName: "Ana", department: "Compta" },
                    { email: "bo@entreprise.fr", firstName: "Bo", department: "RH" },
                    { email: "ANA@entreprise.fr" },
                ],
            },
        });
        const launch = await app.inject({ method: "POST", url: `/api/campaigns/${id}/launch`, headers: auth });
        expect(launch.json() as unknown).toEqual({ queued: 2 });

        for (const job of jobs.jobs.filter((j) => j.name === "campaign.send")) {
            await c.useCases.sendCampaignEmail.execute((job.payload as { targetId: string }).targetId, false);
        }
        expect(sent).toHaveLength(2);
        expect(sent[0]!.headers).toMatchObject({ "X-Klio-Simulation": id });
        const link = /href="https:\/\/klio\.test(\/p\/[^"]+)"/.exec(sent.find((m) => m.to === "ana@entreprise.fr")!.html!)![1]!;

        const training = await app.inject({ method: "GET", url: link, headers: { "user-agent": DESKTOP } });
        expect(training.statusCode).toBe(200);
        expect(training.body).toContain("phishing exercise");
        // Les robots des passerelles mail ne comptent pas.
        await app.inject({ method: "GET", url: link, headers: { "user-agent": "Googlebot/2.1" } });

        // Bo transfère l'e-mail au vérificateur : signalement compté, réponse envoyée.
        const boLink = /href="(https:\/\/klio\.test\/p\/[^"]+)"/.exec(sent.find((m) => m.to === "bo@entreprise.fr")!.html!)![1]!;
        const forwarded = Buffer.from(
            `From: Bo <bo@entreprise.fr>\r\nSubject: Fwd: colis\r\nContent-Type: text/html\r\n\r\n<a href="${boLink}">suivre</a>\r\n`,
        );
        const result = await c.useCases.checkMail.execute(forwarded);
        expect(result).toMatchObject({ reportedSimulations: 1, replied: true });
        expect(sent.at(-1)!.text).toContain("phishing awareness exercise");

        const stats = (await app.inject({ method: "GET", url: `/api/campaigns/${id}`, headers: auth })).json().stats;
        expect(stats).toMatchObject({ targets: 2, sent: 2, opened: 1, clicked: 1, reported: 1 });
        expect(stats.rates).toEqual({ opened: 50, clicked: 50, reported: 50 });
        expect(stats.byDepartment.map((d: { department: string }) => d.department)).toEqual(["Compta", "RH"]);
        // Campagne anonymisée par défaut : pas de résultat nominatif.
        expect((await app.inject({ method: "GET", url: `/api/campaigns/${id}/targets`, headers: auth })).statusCode).toBe(422);
    });
});
