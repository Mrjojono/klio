/**
 * Dossiers, campagnes marketing, historique des liens, export CSV, et statistiques sur de
 * longues périodes (agrégats quotidiens).
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import { CLICKS_CHANNEL } from "../../src/application/clicks/ProcessClick";
import { LinkStatus } from "../../src/domain/entities/Link";
import { buildApp } from "../../src/interface/http/app";
import { RecordingJobs } from "../helpers/fakes";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "link-groups-test-admin-key";
const DAY = 86_400_000;

describe.skipIf(!TEST_DB)("dossiers, campagnes, historique, export, longues périodes", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
    const auth = { authorization: `Bearer ${ADMIN_KEY}` };
    const json = { ...auth, "content-type": "application/json" };
    const run = Date.now().toString(36);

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
            CLICK_PROTECTION: "false",
            THREAT_FEEDS: "none",
            RESOLVE_REDIRECTS: "never",
            ANALYTICS_ROLLUP_AFTER_DAYS: "31",
            KLIO_REGISTRY_ADDRESS: undefined,
            KLIO_REGISTRY_ADMIN_KEY: undefined,
            KLIO_ANCHOR_KEY: undefined,
            KLIO_ANCHOR_SIGNER_URL: undefined,
            KLIO_ANCHOR_ADDRESS: undefined,
        });
        c = await createContainer(env, { jobs: new RecordingJobs(), registry: null, domainAge: null, screenshotter: null });
        app = await buildApp(c, { rateLimit: false });
    });

    afterAll(async () => {
        await app?.close();
        await c?.close();
    });

    const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, headers: json, payload: payload as object });
    const get = (url: string) => app.inject({ method: "GET", url, headers: auth });
    const click = (code: string) =>
        app.inject({ method: "GET", url: `/${code}`, headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/120 Safari/537.36" } });

    it("dossiers : création, rangement d'un lien, filtres, renommage, suppression sans perdre les liens", async () => {
        const folder = await post("/api/folders", { name: `Spring ${run}` });
        expect(folder.statusCode).toBe(201);
        const folderId = folder.json().id;
        expect((await post("/api/folders", { name: `Spring ${run}` })).statusCode).toBe(409);

        const filed = await post("/api/links", { targetUrl: "https://example.com/filed", alias: `filed-${run}`, folderId });
        expect(filed.json().folderId).toBe(folderId);
        await post("/api/links", { targetUrl: "https://example.com/loose", alias: `loose-${run}` });

        const inFolder = (await get(`/api/links?folderId=${folderId}`)).json();
        expect(inFolder.items.map((l: { code: string }) => l.code)).toEqual([`filed-${run}`]);
        const unfiled = (await get("/api/links?folderId=none&limit=100")).json();
        expect(unfiled.items.some((l: { code: string }) => l.code === `loose-${run}`)).toBe(true);
        expect(unfiled.items.some((l: { code: string }) => l.code === `filed-${run}`)).toBe(false);

        const list = (await get("/api/folders")).json();
        expect(list.items.find((f: { id: string }) => f.id === folderId)).toMatchObject({ linkCount: 1 });

        const unknown = await post("/api/links", { targetUrl: "https://example.com/x", folderId: crypto.randomUUID() });
        expect(unknown.statusCode).toBe(404);

        const renamed = await app.inject({ method: "PATCH", url: `/api/folders/${folderId}`, headers: json, payload: { name: `Summer ${run}` } });
        expect(renamed.json().name).toBe(`Summer ${run}`);
        expect((await app.inject({ method: "DELETE", url: `/api/folders/${folderId}`, headers: auth })).statusCode).toBe(204);
        expect((await get(`/api/links/filed-${run}`)).json().folderId).toBeNull();
    });

    it("campagnes marketing : liens, résultats, comparaison, filtre de liste", async () => {
        const a = (await post("/api/marketing-campaigns", { name: `Newsletter ${run}` })).json();
        const b = (await post("/api/marketing-campaigns", { name: `Social ${run}`, description: "Posts" })).json();
        for (const code of ["nl1", "nl2", "so1"]) await post("/api/links", { targetUrl: `https://example.com/${code}`, alias: `${code}-${run}` });

        const added = await post(`/api/marketing-campaigns/${a.id}/links`, { add: [`nl1-${run}`, `nl2-${run}`] });
        expect(added.json().linkCount).toBe(2);
        await post(`/api/marketing-campaigns/${b.id}/links`, { add: [`so1-${run}`, `nl1-${run}`] });
        expect((await post(`/api/marketing-campaigns/${a.id}/links`, { add: ["does-not-exist"] })).statusCode).toBe(404);

        for (let i = 0; i < 3; i++) await click(`nl1-${run}`);
        await click(`so1-${run}`);

        const stats = (await get(`/api/marketing-campaigns/${a.id}/stats`)).json();
        expect(stats.summary.clicks).toBe(3);
        expect(stats.links[0]).toMatchObject({ code: `nl1-${run}`, clicks: 3 });

        const cmp = (await get(`/api/marketing-campaigns/compare?ids=${a.id},${b.id}`)).json();
        expect(cmp.items.map((i: { summary: { clicks: number } }) => i.summary.clicks)).toEqual([3, 4]);
        expect((await get(`/api/marketing-campaigns/compare?ids=${a.id}`)).statusCode).toBe(400);

        const ofLink = (await get(`/api/links/nl1-${run}/marketing-campaigns`)).json();
        expect(ofLink.items.map((x: { name: string }) => x.name).sort()).toEqual([`Newsletter ${run}`, `Social ${run}`]);
        const filtered = (await get(`/api/links?campaignId=${b.id}`)).json();
        expect(filtered.items.map((l: { code: string }) => l.code).sort()).toEqual([`nl1-${run}`, `so1-${run}`]);

        const overview = (await get(`/api/overview?campaignId=${a.id}`)).json();
        expect(overview.summary.clicks).toBe(3);

        expect((await app.inject({ method: "DELETE", url: `/api/marketing-campaigns/${b.id}`, headers: auth })).statusCode).toBe(204);
        expect((await get(`/api/links/so1-${run}`)).statusCode).toBe(200);
    });

    it("historique d'un lien : création, modifications (champs avant/après), suppression", async () => {
        const link = (await post("/api/links", { targetUrl: "https://example.com/h1", alias: `hist-${run}` })).json();
        await app.inject({ method: "PATCH", url: `/api/links/hist-${run}`, headers: json, payload: { title: "Hello", maxClicks: 10, password: "secret-pass" } });
        await app.inject({ method: "DELETE", url: `/api/links/hist-${run}`, headers: auth });

        const log = (await get(`/api/audit?subjectId=${link.id}`)).json();
        const kinds = log.items.map((e: { kind: string }) => e.kind);
        expect(kinds).toEqual(expect.arrayContaining(["link.created", "link.updated", "link.deleted"]));
        const updated = log.items.find((e: { kind: string }) => e.kind === "link.updated");
        expect(updated.payload.changes).toMatchObject({
            title: { from: null, to: "Hello" },
            maxClicks: { from: null, to: 10 },
            password: { from: "none", to: "set" },
        });
        // Jamais le hachage du mot de passe dans l'historique.
        expect(JSON.stringify(log)).not.toContain("scrypt");
    });

    it("export CSV : filtres de la liste, dossier, formules neutralisées", async () => {
        const folder = (await post("/api/folders", { name: `Export ${run}` })).json();
        await post("/api/links", { targetUrl: "https://example.com/e1", alias: `exp-${run}`, title: "=HYPERLINK(1)", tags: ["a", "b"], folderId: folder.id });
        const res = await get(`/api/links/export.csv?folderId=${folder.id}`);
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toContain("text/csv");
        const [header, row] = res.body.trim().split("\n");
        expect(header).toBe("code,shortUrl,targetUrl,title,tags,folder,status,clicks,maxClicks,expiresAt,createdAt");
        expect(row).toContain(`exp-${run},https://klio.test/exp-${run},https://example.com/e1,'=HYPERLINK(1),a|b,Export ${run},ACTIVE,0`);
    });

    it("longues périodes : agrégats quotidiens, mêmes totaux que les clics bruts, répartitions paginées", async () => {
        const link = (await post("/api/links", { targetUrl: "https://example.com/old", alias: `old-${run}` })).json();
        const folder = (await post("/api/folders", { name: `Old ${run}` })).json();
        await app.inject({ method: "PATCH", url: `/api/links/old-${run}`, headers: json, payload: { folderId: folder.id } });
        const base = Date.now() - 60 * DAY;
        const countries = ["FR", "DE", "ES", "IT", "TG"];
        for (let i = 0; i < 10; i++) {
            await c.prisma.clickEvent.create({
                data: {
                    linkId: link.id,
                    userAgent: "test",
                    ipHash: `visitor-${i % 4}`,
                    country: countries[i % 5],
                    isBot: i === 9,
                    clickedAt: new Date(base + (i % 2) * DAY),
                },
            });
        }
        await c.repos.analytics.rebuildDay(new Date(base));
        await c.repos.analytics.rebuildDay(new Date(base + DAY));

        const from = new Date(base - 10 * DAY).toISOString();
        const long = (await get(`/api/overview?folderId=${folder.id}&from=${encodeURIComponent(from)}`)).json();
        expect(long.source).toBe("daily");
        expect(long.summary).toMatchObject({ clicks: 9, botClicks: 1, uniqueVisitorsEstimated: true });
        expect(long.range.interval).toBe("day");

        // Même période courte, lue dans les clics bruts : mêmes clics.
        const shortFrom = new Date(base - DAY).toISOString();
        const shortTo = new Date(base + 2 * DAY).toISOString();
        const short = (await get(`/api/overview?folderId=${folder.id}&from=${encodeURIComponent(shortFrom)}&to=${encodeURIComponent(shortTo)}`)).json();
        expect(short.source).toBe("events");
        expect(short.summary.clicks).toBe(9);

        const page1 = (await get(`/api/analytics/breakdown?dimension=country&folderId=${folder.id}&from=${encodeURIComponent(from)}&limit=3`)).json();
        expect(page1.items).toHaveLength(3);
        expect(page1.hasMore).toBe(true);
        const page2 = (await get(`/api/analytics/breakdown?dimension=country&folderId=${folder.id}&from=${encodeURIComponent(from)}&limit=3&offset=3`)).json();
        expect(page2.hasMore).toBe(false);
        expect([...page1.items, ...page2.items].reduce((n: number, r: { clicks: number }) => n + r.clicks, 0)).toBe(9);

        const top = (await get(`/api/analytics/top-links?folderId=${folder.id}&from=${encodeURIComponent(from)}`)).json();
        expect(top.items[0]).toMatchObject({ code: `old-${run}`, clicks: 9 });

        // Un an : intervalle à la semaine.
        const year = (await get(`/api/overview?folderId=${folder.id}&from=${encodeURIComponent(new Date(Date.now() - 365 * DAY).toISOString())}`)).json();
        expect(year.range.interval).toBe("week");
        expect(year.timeseries.reduce((n: number, b: { clicks: number }) => n + b.clicks, 0)).toBe(9);
    });

    it("écriture partielle : un blocage concurrent n'est pas écrasé en base", async () => {
        const { id } = (await post("/api/links", { targetUrl: "https://example.com/race", alias: `race-${run}` })).json();
        const read = (await c.repos.links.findById(id))!;
        await c.repos.links.block(id, "phishing", new Date());

        const saved = await c.repos.links.update(read, { title: "New title" });
        expect(saved).toMatchObject({ title: "New title", status: "BLOCKED", blockedReason: "phishing" });
        await expect(c.repos.links.update(read, { status: read.status })).rejects.toMatchObject({ code: "LINK_CHANGED" });
        expect((await c.repos.links.findById(id))!.status).toBe(LinkStatus.BLOCKED);
    });

    it("agrégats : valeur « unknown » et valeur absente le même jour, visiteurs revenus comptés une fois", async () => {
        const folder = (await post("/api/folders", { name: `Unique ${run}` })).json();
        const ids: string[] = [];
        for (const n of [1, 2]) {
            ids.push((await post("/api/links", { targetUrl: `https://example.com/u${n}`, alias: `uniq${n}-${run}`, folderId: folder.id })).json().id);
        }
        const base = Date.now() - 50 * DAY;
        // 20 visiteurs, sur 2 liens et 5 jours ; plus un robot sans IP par jour et par lien.
        const data = [0, 1, 2, 3, 4].flatMap((day) =>
            ids.flatMap((linkId) => [
                ...Array.from({ length: 20 }, (_, v) => ({
                    linkId,
                    userAgent: "test",
                    ipHash: `uniq-${run}-${v}`,
                    utmSource: v % 2 ? "unknown" : null,
                    clickedAt: new Date(base + day * DAY),
                })),
                { linkId, userAgent: "bot", isBot: true, clickedAt: new Date(base + day * DAY) },
            ]),
        );
        await c.prisma.clickEvent.createMany({ data });
        for (let day = 0; day < 5; day++) await c.repos.analytics.rebuildDay(new Date(base + day * DAY));

        const scope = { workspaceId: (await c.repos.links.findById(ids[0]!))!.workspaceId, folderId: folder.id };
        const range = { from: new Date(base - 10 * DAY), to: new Date(), includeBots: false };
        const summary = await c.repos.analytics.summary(scope, range);
        expect(summary).toMatchObject({ clicks: 200, botClicks: 10, uniqueVisitorsEstimated: true });
        expect(Math.abs(summary.uniqueVisitors - 20)).toBeLessThanOrEqual(1);
        const top = await c.repos.analytics.topLinks(scope, range, 10);
        const days = await c.repos.analytics.timeseries(scope, range, "day");
        expect([top.length, days.length]).toEqual([2, 5]);
        for (const row of [...top, ...days]) expect(Math.abs(row.uniqueVisitors - 20)).toBeLessThanOrEqual(1);
        expect(await c.repos.analytics.breakdown(scope, range, "utmSource", 10)).toEqual([{ value: "unknown", clicks: 200 }]);
    });

    it("jours dans le fuseau demandé ; en UTC quand les agrégats sont lus", async () => {
        const link = (await post("/api/links", { targetUrl: "https://example.com/tz", alias: `tz-${run}` })).json();
        // 23 h 30 UTC : déjà le lendemain à Tokyo (+9).
        const at = new Date(Date.now() - 3 * DAY);
        at.setUTCHours(23, 30, 0, 0);
        await c.prisma.clickEvent.create({ data: { linkId: link.id, userAgent: "t", clickedAt: at } });
        const day = async (query: string) => {
            const res = await get(`/api/links/${link.id}/stats?interval=day&${query}`);
            const body = res.json();
            return { zone: body.range.timeZone, days: body.timeseries.filter((p: { clicks: number }) => p.clicks).map((p: { bucket: string }) => p.bucket) };
        };
        const from = new Date(at.getTime() - 5 * DAY).toISOString();
        const utc = new Date(at);
        utc.setUTCHours(0, 0, 0, 0);
        expect(await day(`from=${from}`)).toEqual({ zone: "UTC", days: [utc.toISOString()] });
        // Minuit à Tokyo = 15 h UTC la veille.
        expect(await day(`from=${from}&tz=Asia/Tokyo`)).toEqual({ zone: "Asia/Tokyo", days: [new Date(utc.getTime() + 15 * 3_600_000).toISOString()] });
        const long = new Date(at.getTime() - 60 * DAY).toISOString();
        expect((await day(`from=${long}&tz=Asia/Tokyo`)).zone).toBe("UTC");
        expect((await get(`/api/links/${link.id}/stats?tz=%2B05:00`)).statusCode).toBe(400);
    });

    it("carte : lieux, pays seul, clics non situés, agrégats sur une longue période", async () => {
        const link = (await post("/api/links", { targetUrl: "https://example.com/m", alias: `map-${run}` })).json();
        const at = new Date(Date.now() - 2 * DAY);
        const add = (n: number, extra: object) =>
            c.prisma.clickEvent.createMany({ data: Array.from({ length: n }, () => ({ linkId: link.id, userAgent: "t", clickedAt: at, ...extra })) });
        const lome = { country: "Togo", countryCode: "TG", city: "Lomé", latitude: 6.1, longitude: 1.2 };
        await add(5, lome);
        await add(3, { country: "France", countryCode: "FR", city: "Paris" });
        await add(2, { country: "France", countryCode: "FR" });
        await add(4, {});
        await add(1, { ...lome, isBot: true });
        const base = `/api/analytics/places?linkId=${link.id}`;
        const togo = { ...lome, clicks: 5 };
        const france = { country: "France", countryCode: "FR", city: null, latitude: null, longitude: null, clicks: 5 };
        const expected = { places: expect.arrayContaining([togo, france]), located: 10, unlocated: 4, hasMore: false, sources: [] };

        const recent = (await get(base)).json();
        expect(recent).toEqual(expected);
        expect(recent.places).toHaveLength(2);
        expect((await get(`${base}&includeBots=true`)).json().located).toBe(11);
        const filtered = (await get(`${base}&country=Togo`)).json();
        expect(filtered).toEqual({ places: [togo], located: 5, unlocated: 0, hasMore: false, sources: [] });
        expect((await get(`${base}&limit=1`)).json()).toMatchObject({ places: [{ clicks: 5 }], located: 10, unlocated: 4, hasMore: true });

        await c.repos.analytics.rebuildDay(at);
        const long = (await get(`${base}&from=${new Date(Date.now() - 90 * DAY).toISOString()}`)).json();
        expect(long).toEqual(expected);
    });

    it("zone de carte : chiffres, export et refus d'une zone invalide", async () => {
        const link = (await post("/api/links", { targetUrl: "https://example.com/z", alias: `zone-${run}` })).json();
        const other = (await post("/api/links", { targetUrl: "https://example.com/z2", alias: `zone2-${run}` })).json();
        const at = new Date(Date.now() - 2 * DAY);
        const add = (linkId: string, n: number, extra: object) =>
            c.prisma.clickEvent.createMany({ data: Array.from({ length: n }, () => ({ linkId, userAgent: "agent-secret", ip: "203.0.113.9", asOrg: `zone-${run}`, clickedAt: at, ...extra })) });
        await add(link.id, 1_200, { country: "Togo", countryCode: "TG", city: "Lomé", latitude: 6.1, longitude: 1.2, device: "mobile" });
        await add(other.id, 2, { country: "Ghana", countryCode: "GH", city: "Accra", latitude: 5.6, longitude: -0.2, device: "desktop" });
        await add(link.id, 3, { country: "France", countryCode: "FR", city: "Paris", latitude: 48.9, longitude: 2.4 });
        await add(link.id, 4, { country: "Togo", countryCode: "TG" });
        // Les autres tests de ce fichier ont aussi des clics à Lomé.
        const mine = `asOrg=zone-${run}`;
        const gulf = `${mine}&area=-1,5;2,5;2,7;-1,7`;
        const only = `linkId=${other.id}`;

        const zone = (await get(`/api/overview?${gulf}`)).json();
        expect(zone.breakdowns.country).toEqual([{ value: "Togo", clicks: 1_200 }, { value: "Ghana", clicks: 2 }]);
        expect(zone.topLinks.map((l: { code: string }) => l.code)).toEqual([link.code, other.code]);
        const old = new Date(Date.now() - 90 * DAY).toISOString();
        expect((await get(`/api/overview?${gulf}&from=${old}`)).json().summary.clicks).toBe(1_202);
        // Triangle : Lomé est dans le rectangle englobant, mais hors de la zone.
        expect((await get(`/api/analytics/places?${mine}&area=-1,5;2,5;-1,7`)).json().places.map((p: { city: string }) => p.city)).toEqual(["Accra"]);

        const places = await get(`/api/analytics/places.csv?${gulf}&${only}`);
        expect(places.body).toBe("country,countryCode,city,latitude,longitude,clicks\nGhana,GH,Accra,5.6,-0.2,2\n");
        const clicks = await get(`/api/analytics/clicks.csv?${gulf}`);
        const lines = clicks.body.trim().split("\n");
        expect(new Set(lines).size).toBeGreaterThan(2);
        expect(lines).toHaveLength(1_203);
        expect(clicks.body).not.toContain("203.0.113.9");
        expect(clicks.body).not.toContain("agent-secret");
        expect((await get(`/api/analytics/clicks.csv?area=1,1;2,2`)).statusCode).toBe(400);
        expect((await get(`/api/overview?area=1,1;2,2;3,300`)).statusCode).toBe(400);
    });

    it("lieux à QR code : liens, chiffres, erreur mesurée de chaque base", async () => {
        const place = (await post("/api/qr-places", { name: `Kara market ${run}`, latitude: 9.5511, longitude: 1.1861 })).json();
        expect((await post("/api/qr-places", { name: `Kara market ${run}`, latitude: 1, longitude: 1 })).json().error.code).toBe("PLACE_NAME_TAKEN");
        expect((await post("/api/qr-places", { name: "x", latitude: 91, longitude: 1 })).statusCode).toBe(400);
        const bulk = (await post("/api/links/bulk", { links: [{ targetUrl: "https://example.com/p", qrPlaceId: place.id }, { targetUrl: "https://example.com/p", qrPlaceId: crypto.randomUUID() }] })).json().results;
        expect(bulk.map((r: { ok: boolean }) => r.ok)).toEqual([true, false]);
        const link = bulk[0].link;
        expect(link.qrPlaceId).toBe(place.id);

        const at = new Date(Date.now() - DAY);
        const near = [9.6, 1.2];
        const lome = [6.1, 1.2];
        const add = (n: number, extra: object) => c.prisma.clickEvent.createMany({ data: Array.from({ length: n }, () => ({ linkId: link.id, userAgent: "t", clickedAt: at, ...extra })) });
        await add(3, { city: "Lomé", country: "Togo", countryCode: "TG", latitude: 6.1, longitude: 1.2, network: "isp", cityRisk: "medium", geoGuesses: { dbip: lome, geolite2: near } });
        await add(1, { city: "Lomé", country: "Togo", countryCode: "TG", latitude: 6.1, longitude: 1.2, network: "mobile", cityRisk: "high", geoGuesses: { dbip: lome } });
        await add(5, { isBot: true, geoGuesses: { dbip: near } });
        await add(1, {});

        const { items } = (await get("/api/qr-places/accuracy")).json();
        const of = (source: string, network = "all") => items.find((i: { source: string; network: string }) => i.source === source && i.network === network);
        expect(of("dbip")).toMatchObject({ clicks: 4, within50Km: 0 });
        expect(Math.round(of("dbip").medianKm / 10)).toBe(38);
        expect(of("geolite2")).toMatchObject({ clicks: 3, within50Km: 1 });
        expect(of("geolite2").medianKm).toBeLessThan(10);
        expect(of("combined").clicks).toBe(4);
        expect(of("dbip", "mobile").clicks).toBe(1);

        const listed = (await get(`/api/qr-places?q=${run}`)).json().items;
        expect(listed).toMatchObject([{ id: place.id, linkCount: 1 }]);
        const seen = (await get(`/api/overview?qrPlaceId=${place.id}`)).json();
        expect(seen.summary.clicks).toBe(5);
        expect(seen.breakdowns.cityRisk).toEqual([{ value: "medium", clicks: 3 }, { value: "high", clicks: 1 }, { value: "unknown", clicks: 1 }]);
        expect((await get(`/api/overview?qrPlaceId=${place.id}&cityRisk=high`)).json().summary.clicks).toBe(1);
        expect((await get(`/api/links?qrPlaceId=${place.id}`)).json().items).toHaveLength(1);

        expect((await get(`/api/links?codes=${link.code},nope`)).json().items).toMatchObject([{ code: link.code }]);
        expect((await get(`/api/qr-places?ids=${place.id}`)).json().items).toHaveLength(1);
        expect((await get("/api/qr-places?ids=1")).statusCode).toBe(400);

        const inject = (method: "PATCH" | "DELETE", url: string, payload?: object) => app.inject({ method, url, headers: payload ? json : auth, payload: payload && JSON.stringify(payload) });
        expect((await inject("PATCH", `/api/qr-places/${place.id}`, { latitude: 9.6 })).json()).toMatchObject({ latitude: 9.6, longitude: 1.1861 });
        expect((await inject("DELETE", `/api/qr-places/${place.id}`)).statusCode).toBe(204);
        expect((await get(`/api/links/${link.code}`)).json().qrPlaceId).toBeNull();
    });

    it("une ville placée à deux endroits voisins ne fait qu'un lieu, deux homonymes en font deux", async () => {
        const link = (await post("/api/links", { targetUrl: "https://example.com/h", alias: `same-${run}` })).json();
        const at = (n: number, latitude: number, longitude: number) =>
            c.prisma.clickEvent.createMany({ data: Array.from({ length: n }, () => ({ linkId: link.id, userAgent: "t", clickedAt: new Date(Date.now() - DAY), country: "Ghana", countryCode: "GH", city: "Accra", latitude, longitude })) });
        await at(3, 5.6, -0.2);
        await at(2, 5.7, -0.1);
        await at(1, 9.4, -0.8);
        const { places, located } = (await get(`/api/analytics/places?linkId=${link.id}`)).json();
        expect(places.map((p: { latitude: number; clicks: number }) => [p.latitude, p.clicks])).toEqual([[5.6, 5], [9.4, 1]]);
        expect(located).toBe(6);
    });

    it("conversions par source : ventes, montants par devise, filtres, longue période", async () => {
        const link = (await post("/api/links", { targetUrl: "https://example.com/c", alias: `conv-${run}` })).json();
        const at = new Date(Date.now() - 2 * DAY);
        const add = async (n: number, extra: object) => {
            const ids = Array.from({ length: n }, () => crypto.randomUUID());
            await c.prisma.clickEvent.createMany({ data: ids.map((id) => ({ id, linkId: link.id, userAgent: "t", clickedAt: at, ...extra })) });
            return ids;
        };
        const news = await add(4, { refererHost: "news.example", device: "mobile" });
        const direct = await add(6, { device: "desktop" });
        const bot = await add(1, { refererHost: "news.example", isBot: true });
        await add(5, { refererHost: "quiet.example" });
        const convert = async (clickId: string, body: object) => expect((await post("/api/track/conversion", { clickId, ...body })).statusCode).toBe(201);
        await convert(news[0]!, { type: "SALE", amount: 2_000_000_000, currency: "EUR" });
        await convert(news[1]!, { type: "SALE", amount: 2_000_000_000, currency: "EUR" });
        await convert(bot[0]!, { type: "SALE", amount: 500, currency: "USD" });
        await convert(news[2]!, { type: "LEAD", amount: 999, currency: "EUR" });
        await convert(direct[0]!, { type: "LEAD" });
        await convert(direct[1]!, { type: "CUSTOM", name: "demo" });

        // Fin explicite : par défaut elle vaut « maintenant », borne exclue, et la dernière
        // conversion peut dater de la même milliseconde.
        const to = new Date(Date.now() + 60_000).toISOString();
        const base = `/api/analytics/conversions?linkId=${link.id}&dimension=refererHost&to=${to}`;
        // Au-delà d'un entier 32 bits ; un prospect n'est pas du chiffre d'affaires.
        const revenue = [{ currency: "EUR", amount: 4_000_000_000 }, { currency: "USD", amount: 500 }];
        const expected = {
            dimension: "refererHost",
            totals: { leads: 2, sales: 3, custom: 1, revenue },
            items: [
                { value: "news.example", clicks: 4, leads: 1, sales: 3, custom: 0, revenue },
                { value: "unknown", clicks: 6, leads: 1, sales: 0, custom: 1, revenue: [] },
            ],
            hasMore: false,
        };
        const recent = (await get(base)).json();
        expect(recent).toEqual(expected);
        const filtered = (await get(`${base}&device=desktop`)).json();
        expect(filtered).toMatchObject({ totals: { leads: 1, sales: 0, revenue: [] }, items: [{ value: "unknown", clicks: 6 }] });
        const second = (await get(`${base}&limit=1&offset=1`)).json();
        expect(second).toMatchObject({ totals: { sales: 3 }, items: [{ value: "unknown" }], hasMore: false });
        expect((await get(`${base}&limit=1`)).json().hasMore).toBe(true);
        expect((await get(`/api/links/conv-${run}/stats`)).json().conversions).toMatchObject({ leads: 2, sales: 3 });

        await c.repos.analytics.rebuildDay(at);
        const long = (await get(`${base}&from=${new Date(Date.now() - 90 * DAY).toISOString()}`)).json();
        expect(long).toEqual(expected);
    });

    it("filtres cumulés, comparaison à la période précédente, export CSV", async () => {
        const link = (await post("/api/links", { targetUrl: "https://example.com/f", alias: `filt-${run}` })).json();
        const now = Date.now();
        const add = (n: number, ageDays: number, extra: object) =>
            c.prisma.clickEvent.createMany({
                data: Array.from({ length: n }, (_, i) => ({ linkId: link.id, userAgent: "t", ipHash: `h${i}`, clickedAt: new Date(now - ageDays * DAY), ...extra })),
            });
        await add(5, 1, { country: "France", device: "mobile", utmMedium: "email", utmCampaign: "=winter" });
        await add(3, 1, { country: "France", device: "desktop" });
        await add(4, 1, { country: "Togo", device: "mobile" });
        await add(2, 1, { device: "mobile", isBot: true, country: "France" });
        await add(6, 9, { country: "France", device: "mobile" });
        const base = `linkId=${link.id}`;

        const all = (await get(`/api/overview?${base}`)).json();
        expect(all.summary.clicks).toBe(12);
        expect(all.breakdowns.country).toEqual([{ value: "France", clicks: 8 }, { value: "Togo", clicks: 4 }]);
        expect(all.breakdowns.utmMedium).toEqual([{ value: "unknown", clicks: 7 }, { value: "email", clicks: 5 }]);
        // Une lecture groupée donne la même chose que dimension par dimension.
        for (const d of ["country", "device", "utmMedium", "utmCampaign", "browser"]) {
            const one = (await get(`/api/analytics/breakdown?${base}&dimension=${d}`)).json();
            expect(all.breakdowns[d]).toEqual(one.items);
        }

        const both = (await get(`/api/overview?${base}&country=France&device=mobile`)).json();
        expect(both.summary).toMatchObject({ clicks: 5, uniqueVisitors: 5, botClicks: 2 });
        expect(both.previous.clicks).toBe(6);
        expect(both.breakdowns.device).toEqual([{ value: "mobile", clicks: 5 }]);
        expect(both.topLinks).toMatchObject([{ code: `filt-${run}`, clicks: 5 }]);
        const sum = (s: { clicks: number }[]) => s.reduce((n, b) => n + b.clicks, 0);
        expect(sum(both.timeseries)).toBe(5);
        expect(sum(both.previousTimeseries)).toBe(6);
        expect((await get(`/api/overview?${base}&utmMedium=unknown`)).json().summary.clicks).toBe(7);
        expect((await get(`/api/overview?${base}&country=${encodeURIComponent("' OR 1=1 --")}`)).json().summary.clicks).toBe(0);

        // Longue période : les agrégats sans filtre, les clics bruts avec.
        for (const age of [1, 9]) await c.repos.analytics.rebuildDay(new Date(now - age * DAY));
        const from = new Date(now - 90 * DAY).toISOString();
        const long = (await get(`/api/overview?${base}&from=${from}`)).json();
        expect(long.source).toBe("daily");
        expect(long.breakdowns.country).toEqual([{ value: "France", clicks: 14 }, { value: "Togo", clicks: 4 }]);
        expect(long.breakdowns.utmCampaign).toContainEqual({ value: "=winter", clicks: 5 });
        const filtered = (await get(`/api/overview?${base}&from=${from}&country=France`)).json();
        expect(filtered).toMatchObject({ source: "events", summary: { clicks: 14 } });

        const csv = await get(`/api/analytics/breakdown.csv?${base}&dimension=utmCampaign&country=France`);
        expect(csv.headers["content-type"]).toContain("text/csv");
        expect(csv.body.split("\n")[0]).toBe("utmCampaign,clicks");
        // Pas de formule exécutable dans un tableur.
        expect(csv.body).not.toMatch(/^=winter/m);
    });

    it("clics en direct : le flux suit les filtres de la page, campagne comprise", async () => {
        const inside = (await post("/api/links", { targetUrl: "https://example.com/a", alias: `live-in-${run}` })).json();
        const outside = (await post("/api/links", { targetUrl: "https://example.com/b", alias: `live-out-${run}` })).json();
        const { workspaceId } = await c.prisma.link.findUniqueOrThrow({ where: { id: inside.id } });
        const campaign = await c.prisma.marketingCampaign.create({ data: { workspaceId, name: `Live ${run}`, links: { create: { linkId: inside.id } } } });

        const base = await app.listen({ port: 0, host: "127.0.0.1" });
        const stop = new AbortController();
        const res = await fetch(`${base}/api/events?campaignId=${campaign.id}&country=Togo&includeBots=false`, { headers: auth, signal: stop.signal });
        expect(res.headers.get("content-type")).toContain("text/event-stream");
        const position = { latitude: 6.1, longitude: 1.2 };
        const publish = (linkId: string, id: string, click: object) =>
            c.eventBus.publish(CLICKS_CHANNEL, { type: "click", workspaceId, linkId, code: "x", position, click: { id, isBot: false, country: "Togo", ...click } });

        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let text = "";
        // Les clics à écarter partent en premier ; on lit jusqu'à celui qui doit arriver.
        await Bun.sleep(200);
        await publish(outside.id, "other-link", {});
        await publish(inside.id, "other-country", { country: "France" });
        await publish(inside.id, "robot", { isBot: true });
        await publish(inside.id, "expected", {});
        while (!text.includes("expected")) {
            const { value, done } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
        }
        await Bun.sleep(200);
        stop.abort();
        const received = text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
        expect(received).toMatchObject([{ linkId: inside.id, position, click: { id: "expected" } }]);
    });
});
