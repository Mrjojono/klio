/**
 * Tests d'intégration sur un vrai Postgres + Redis.
 * Ignorés sauf si TEST_DATABASE_URL est défini (base dédiée : elle est vidée à chaque exécution).
 *
 *   TEST_DATABASE_URL=postgresql://klio:klio@127.0.0.1:55432/klio_test REDIS_PORT=56379 bun test tests/integration
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import { buildApp } from "../../src/interface/http/app";
import type { IThreatSource, MailMessage } from "../../src/domain/services";
import { RecordingJobs } from "../helpers/fakes";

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
        });
        app = await buildApp(c, { rateLimit: false });
    });

    beforeEach(async () => {
        jobs.jobs.length = 0;
        sent.length = 0;
        await c.prisma.$executeRawUnsafe(
            'TRUNCATE "Conversion", "WebhookDelivery", "ClickEvent", "Anchor", "Link", "UrlScan", "SecurityEvent", "AbuseReport", "PhishingCampaign", "AuditEntry" CASCADE',
        );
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
        // 5 clics + les analyses de sécurité (cache désactivé ici : une par clic et une à la création).
        expect(result.created?.leafCount).toBe(5 + result.created!.auditCount);
        expect(result.created?.auditCount).toBe(6);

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
        expect(log.items.map((e: { kind: string }) => e.kind)).toEqual(["link.blocked"]);
        const entry = log.items[0];
        expect(entry.anchored).toBe(false);
        const early = await app.inject({ method: "GET", url: `/api/audit/${entry.id}/proof`, headers: auth });
        expect(early.json() as unknown).toMatchObject({ error: { code: "NOT_ANCHORED_YET" } });

        const anchored = await c.useCases.runAnchoring.execute(new Date(Date.now() + 5 * 60_000));
        expect(anchored.created?.auditCount).toBe(2); // analyse à la création + blocage manuel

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

        expect((await app.inject({ method: "GET", url: "/api/auth/session", headers: { cookie } })).json() as unknown).toEqual({ required: true, authenticated: true });
        expect((await app.inject({ method: "GET", url: "/api/links", headers: { cookie } })).statusCode).toBe(200);
        const payload = { targetUrl: "https://example.com" };
        expect((await app.inject({ method: "POST", url: "/api/links", headers: { cookie }, payload })).statusCode).toBe(403);
        expect((await app.inject({ method: "POST", url: "/api/links", headers: { cookie, "x-requested-with": "klio" }, payload })).statusCode).toBe(201);

        const out = await app.inject({ method: "POST", url: "/api/auth/logout" });
        expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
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
