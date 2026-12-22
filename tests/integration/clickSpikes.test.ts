/** Pics de clics (ADR-013) : détection sur PostgreSQL, alertes, revue et réglages. */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import type { MailMessage } from "../../src/domain/services";
import { buildApp } from "../../src/interface/http/app";
import { RecordingJobs } from "../helpers/fakes";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "click-spikes-test-admin-key";
const MIN = 60_000;
const DAY = 86_400_000;

describe.skipIf(!TEST_DB)("pics de clics", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
    const jobs = new RecordingJobs();
    const sent: MailMessage[] = [];
    const run = Date.now().toString(36);
    // Midi UTC, dans le passé : le résultat ne dépend pas de l'heure des tests.
    const now = new Date(Math.floor(Date.now() / DAY) * DAY - 2 * DAY + DAY / 2);
    let workspaceId = "";
    const headers = () => ({ authorization: `Bearer ${ADMIN_KEY}`, "content-type": "application/json", "x-klio-workspace": workspaceId });
    const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url, headers: headers(), payload: payload ?? (method === "GET" ? undefined : {}) });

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
            CONSOLE_URL: "https://console.example.com",
            MAIL_FROM: "klio@example.com",
            CLICK_PROTECTION: "false",
            THREAT_FEEDS: "none",
            RESOLVE_REDIRECTS: "never",
            KLIO_REGISTRY_ADDRESS: undefined,
            KLIO_REGISTRY_ADMIN_KEY: undefined,
            KLIO_ANCHOR_KEY: undefined,
            KLIO_ANCHOR_SIGNER_URL: undefined,
            KLIO_ANCHOR_ADDRESS: undefined,
        });
        c = await createContainer(env, {
            jobs,
            registry: null,
            domainAge: null,
            screenshotter: null,
            mailer: { send: async (m) => void sent.push(m) },
            webhookPolicy: { assertAllowed: async () => {} },
        });
        app = await buildApp(c, { rateLimit: false });
        const ws = await c.prisma.workspace.create({ data: { name: `Spikes ${run}`, slug: `spikes-${run}` } });
        workspaceId = ws.id;
        for (const [name, role] of [["boss", "OWNER"], ["reader", "VIEWER"]] as const) {
            await c.prisma.user.create({
                data: { email: `${name}-${run}@example.com`, name, passwordHash: "x", memberships: { create: { workspaceId, role } } },
            });
        }
    });

    afterAll(async () => {
        await c?.prisma.workspace.deleteMany({ where: { id: workspaceId } });
        await c?.prisma.user.deleteMany({ where: { email: { endsWith: `-${run}@example.com` } } });
        await app?.close();
        await c?.close();
    });

    async function link(code: string) {
        const res = await call("POST", "/api/links", { targetUrl: "https://example.com/x", alias: `${code}-${run}` });
        await c.prisma.link.update({ where: { id: res.json().id }, data: { createdAt: new Date(now.getTime() - 30 * DAY) } });
        return res.json().id as string;
    }
    const clicks = (linkId: string, count: number, at: Date, extra: object = {}) =>
        c.prisma.clickEvent.createMany({ data: Array.from({ length: count }, () => ({ linkId, userAgent: "t", clickedAt: at, ...extra })) });

    it("ouvre un pic, prévient une fois, le suit puis le referme", async () => {
        const quiet = await link("quiet");
        const steady = await link("steady");
        const hot = await link("hot");
        await call("PUT", `/api/links/hot-${run}/webhook`, { url: "https://hooks.example.com/klio" });
        const recent = new Date(now.getTime() - 5 * MIN);
        await clicks(quiet, 60, recent);
        // Lien très fréquenté : environ 30 clics par fenêtre, 150 n'a rien d'anormal.
        await c.prisma.clickDaily.createMany({
            data: Array.from({ length: 7 }, (_, i) => ({ day: new Date(now.getTime() - (i + 1) * DAY), linkId: steady, workspaceId, clicks: 4_320, humanClicks: 4_320 })),
        });
        await clicks(steady, 150, recent);
        await clicks(hot, 90, recent, { country: "France", refererHost: "news.example" });
        await clicks(hot, 30, recent, { isBot: true, country: "Ireland" });
        jobs.jobs.length = 0;

        expect(await c.useCases.detectClickSpikes.execute(now)).toMatchObject({ opened: 1, ongoing: 0 });
        const list = (await call("GET", "/api/click-spikes?status=open")).json();
        expect(list.items).toHaveLength(1);
        expect(list.items[0]).toMatchObject({
            link: { code: `hot-${run}` },
            peakClicks: 120,
            peakBotClicks: 30,
            usualClicks: 0,
            topCountry: "France",
            topReferer: "news.example",
            endedAt: null,
            reviewedAt: null,
        });

        // Un e-mail, au propriétaire seulement ; un webhook sur le lien.
        expect(sent.map((m) => m.to)).toEqual([`boss-${run}@example.com`]);
        expect(sent[0]!.text).toContain(`/hot-${run}: 120 clicks in 10 minutes (usually about 0), 25% from bots`);
        expect(sent[0]!.text).toContain("https://console.example.com/alerts");
        const hooks = await c.prisma.webhookDelivery.findMany({ where: { linkId: hot, event: "link.click_spike" } });
        expect(hooks).toHaveLength(1);
        expect(jobs.jobs.filter((j) => j.name === "webhook.deliver")).toHaveLength(1);

        // Toujours en cours deux minutes plus tard : suivi, sans nouvelle alerte.
        await clicks(hot, 50, new Date(now.getTime() + MIN));
        expect(await c.useCases.detectClickSpikes.execute(new Date(now.getTime() + 2 * MIN))).toMatchObject({ opened: 0, ongoing: 1 });
        expect(sent).toHaveLength(1);
        expect((await call("GET", "/api/click-spikes")).json().items[0].peakClicks).toBe(170);

        // Calme : refermé après une heure seulement.
        await c.useCases.detectClickSpikes.execute(new Date(now.getTime() + 40 * MIN));
        expect((await call("GET", "/api/click-spikes")).json().items[0].endedAt).toBeNull();
        await c.useCases.detectClickSpikes.execute(new Date(now.getTime() + 63 * MIN));
        const ended = (await call("GET", "/api/click-spikes")).json().items[0];
        expect(ended.endedAt).toBe(new Date(now.getTime() + 2 * MIN).toISOString());

        // Repères du graphique : pics actifs pendant la période, dans le périmètre choisi.
        const during = async (from: number, to: number, extra = "") => {
            const q = `from=${new Date(now.getTime() + from * MIN).toISOString()}&to=${new Date(now.getTime() + to * MIN).toISOString()}${extra}`;
            return (await call("GET", `/api/click-spikes?${q}`)).json().items.length;
        };
        expect(await during(-60, -10)).toBe(0);
        expect(await during(-60, 0)).toBe(1);
        expect(await during(1, 60)).toBe(1);
        expect(await during(3, 60)).toBe(0);
        const folder = (await c.prisma.linkFolder.create({ data: { workspaceId, name: `F ${run}` } })).id;
        const campaign = (await c.prisma.marketingCampaign.create({ data: { workspaceId, name: `C ${run}`, links: { create: { linkId: hot } } } })).id;
        expect(await during(-60, 0, `&linkId=${hot}`)).toBe(1);
        expect(await during(-60, 0, `&linkId=${quiet}`)).toBe(0);
        expect(await during(-60, 0, `&campaignId=${campaign}`)).toBe(1);
        expect(await during(-60, 0, `&folderId=${folder}`)).toBe(0);
        expect(await c.repos.links.isInGroups(hot, { campaignId: campaign })).toBe(true);
        expect(await c.repos.links.isInGroups(hot, { campaignId: campaign, folderId: folder })).toBe(false);

        const reviewed = await call("POST", `/api/click-spikes/${ended.id}/review`);
        expect(reviewed.statusCode).toBe(200);
        expect(reviewed.json().reviewedAt).toBeString();
        expect((await call("GET", "/api/click-spikes?status=open")).json().items).toHaveLength(0);
        // Le lien n'est ni bloqué ni désactivé.
        expect((await call("GET", `/api/links/hot-${run}`)).json().status).toBe("ACTIVE");
    });

    it("réglages par workspace, validés et journalisés", async () => {
        const initial = (await call("GET", "/api/workspace/click-alerts")).json();
        expect(initial).toEqual({ enabled: true, factor: 10, minClicks: 100, emailAdmins: true });
        expect((await call("PUT", "/api/workspace/click-alerts", { ...initial, factor: 1 })).statusCode).toBe(400);

        const later = new Date(now.getTime() + DAY / 4);
        const small = await link("small");
        await clicks(small, 20, new Date(later.getTime() - MIN));
        await call("PUT", "/api/workspace/click-alerts", { ...initial, enabled: false, minClicks: 15 });
        expect(await c.useCases.detectClickSpikes.execute(later)).toMatchObject({ opened: 0 });
        sent.length = 0;
        await call("PUT", "/api/workspace/click-alerts", { ...initial, minClicks: 15, emailAdmins: false });
        expect(await c.useCases.detectClickSpikes.execute(later)).toMatchObject({ opened: 1 });
        expect(sent).toHaveLength(0);

        const audit = (await call("GET", "/api/audit?kind=alerts.changed")).json();
        expect(audit.items[0].payload).toMatchObject({ from: { enabled: false }, to: { minClicks: 15, emailAdmins: false } });

        // Un autre workspace ne voit pas ces pics.
        const other = await app.inject({ method: "GET", url: "/api/click-spikes", headers: { ...headers(), "x-klio-workspace": "default" } });
        expect(other.json().items).toHaveLength(0);
    });
});
