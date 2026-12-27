/**
 * Règles de détection en base (ADR-010) : valeurs posées par la migration, modification
 * à chaud (sans redéploiement), ajouts d'un workspace, droits et journal d'audit.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import { buildApp } from "../../src/interface/http/app";
import { RecordingJobs } from "../helpers/fakes";
import { rules as fixture } from "../helpers/rules";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "detection-rules-test-admin-key";

describe.skipIf(!TEST_DB)("règles de détection en base", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
    const auth = { authorization: `Bearer ${ADMIN_KEY}`, "content-type": "application/json" };
    const url = "/api/workspace/detection-rules";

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
            CLICK_PROTECTION: "true",
            THREAT_FEEDS: "none",
            SCAN_CACHE_TTL_MINUTES: "0",
            RESOLVE_REDIRECTS: "never",
            KLIO_REGISTRY_ADDRESS: undefined,
            KLIO_REGISTRY_ADMIN_KEY: undefined,
            KLIO_ANCHOR_KEY: undefined,
            KLIO_ANCHOR_SIGNER_URL: undefined,
            KLIO_ANCHOR_ADDRESS: undefined,
        });
        c = await createContainer(env, { jobs: new RecordingJobs(), registry: null, domainAge: null, screenshotter: null });
        app = await buildApp(c, { rateLimit: false });
        // État de départ : règles du workspace vides, règles communes = migration.
        await app.inject({ method: "PUT", url, headers: auth, payload: {} });
    });

    afterAll(async () => {
        // On remet les règles communes d'origine pour les autres tests.
        await app?.inject({ method: "PUT", url: "/api/platform/detection-rules", headers: auth, payload: fixture });
        await app?.inject({ method: "PUT", url, headers: auth, payload: {} });
        await app?.close();
        await c?.close();
    });

    const create = (targetUrl: string) => app.inject({ method: "POST", url: "/api/links", headers: auth, payload: { targetUrl } });

    it("mots de passe courants : réglables à chaud, gardés si un ancien client ne les envoie pas", async () => {
        const put = (payload: object) => app.inject({ method: "PUT", url: "/api/platform/detection-rules", headers: auth, payload });
        const { passwordWords, ...older } = fixture;
        expect((await put(older)).json().platform.passwordWords).toEqual(passwordWords);
        expect((await put({ ...fixture, passwordWords: [...passwordWords, "baobab"] })).json().platform.passwordWords).toContain("baobab");
        expect((await put({ ...fixture, passwordWords: ["mot 1"] })).statusCode).toBe(400);
        expect(c.detection.current().passwordWords).toContain("baobab");
        await put(fixture);
    });

    it("la migration pose les règles communes (mêmes valeurs que la fixture des tests)", async () => {
        const res = await app.inject({ method: "GET", url, headers: auth });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        const { updatedAt: _, ...platform } = body.platform;
        expect(platform).toEqual(JSON.parse(JSON.stringify(fixture)));
        expect(body.canEditPlatform).toBe(true);
        expect(body.workspace).toMatchObject({ brands: {}, phishingWords: [], riskySuffixes: [], scores: {} });
    });

    it("une marque ajoutée au workspace est détectée tout de suite, sans redéploiement", async () => {
        const target = "https://acmebank-login.example/";
        expect((await create(target)).statusCode).toBe(201);

        const put = await app.inject({
            method: "PUT",
            url,
            headers: auth,
            payload: { brands: { acmebank: ["acmebank.com"] }, scores: { brand_impersonation: 90 } },
        });
        expect(put.statusCode).toBe(200);
        expect(put.json().workspace).toMatchObject({ brands: { acmebank: ["acmebank.com"] }, scores: { brand_impersonation: 90 } });

        const refused = await create("https://acmebank-secure.example/");
        expect(refused.statusCode).toBe(422);
        expect(refused.json().error.code).toBe("UNSAFE_URL");
        // Le site officiel reste accepté.
        expect((await create("https://www.acmebank.com/")).statusCode).toBe(201);

        // Trace au journal d'audit : qui a changé les règles.
        const audit = await app.inject({ method: "GET", url: "/api/audit?kind=detection.changed", headers: auth });
        expect(audit.statusCode).toBe(200);
        expect(audit.json().items[0]).toMatchObject({ kind: "detection.changed", payload: { scope: "workspace", brands: 1 } });
    });

    it("les poids communs changent à chaud ; une valeur invalide est refusée avec son champ", async () => {
        const platform = { ...fixture, scores: { ...fixture.scores, risky_tld: 0, phishing_words: 0, brand_impersonation: 0 } };
        const put = await app.inject({ method: "PUT", url: "/api/platform/detection-rules", headers: auth, payload: platform });
        expect(put.statusCode).toBe(200);
        expect(put.json().platform.scores.risky_tld).toBe(0);

        const bad = await app.inject({
            method: "PUT",
            url: "/api/platform/detection-rules",
            headers: auth,
            payload: { ...fixture, scores: { ...fixture.scores, homograph: 500 } },
        });
        expect(bad.statusCode).toBe(400);
        expect(JSON.stringify(bad.json())).toContain("homograph");
    });

    it("seul un administrateur de la plateforme change les règles communes ; un MEMBER ne change rien", async () => {
        const created = await app.inject({ method: "POST", url: "/api/workspace/api-keys", headers: auth, payload: { name: "rules-member", role: "MEMBER" } });
        expect(created.statusCode).toBe(201);
        const memberKey = created.json().key as string;
        const member = { authorization: `Bearer ${memberKey}`, "content-type": "application/json" };

        expect((await app.inject({ method: "GET", url, headers: member })).json().canEditPlatform).toBe(false);
        expect((await app.inject({ method: "PUT", url, headers: member, payload: {} })).statusCode).toBe(403);
        expect((await app.inject({ method: "PUT", url: "/api/platform/detection-rules", headers: member, payload: fixture })).statusCode).toBe(403);
    });
});
