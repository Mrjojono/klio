/**
 * IP du client derrière un proxy de bord (Cloudflare devant Render) : l'en-tête configuré
 * dans CLIENT_IP_HEADER prime sur X-Forwarded-For, jusqu'à l'IP enregistrée sur le clic.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import { buildApp } from "../../src/interface/http/app";
import { applyClientIpHeader } from "../../src/interface/http/apiGuards";
import { RecordingJobs } from "../helpers/fakes";

describe("applyClientIpHeader", () => {
    it("remplace X-Forwarded-For par l'en-tête du proxy de bord", () => {
        const h: Record<string, string | string[] | undefined> = { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1, 10.0.0.1" };
        applyClientIpHeader(h, "cf-connecting-ip");
        expect(h["x-forwarded-for"]).toBe("203.0.113.7");
    });

    it("ignore un en-tête absent, invalide ou non configuré", () => {
        const base = { "x-forwarded-for": "1.1.1.1" };
        for (const [h, header] of [
            [{ ...base }, "cf-connecting-ip"],
            [{ ...base, "cf-connecting-ip": "not-an-ip" }, "cf-connecting-ip"],
            [{ ...base, "cf-connecting-ip": "203.0.113.7" }, undefined],
        ] as const) {
            const copy: Record<string, string | string[] | undefined> = { ...h };
            applyClientIpHeader(copy, header);
            expect(copy["x-forwarded-for"]).toBe("1.1.1.1");
        }
    });

    it("accepte IPv6", () => {
        const h: Record<string, string | string[] | undefined> = { "cf-connecting-ip": "2001:db8::1" };
        applyClientIpHeader(h, "cf-connecting-ip");
        expect(h["x-forwarded-for"]).toBe("2001:db8::1");
    });
});

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "client-ip-test-admin-key";

describe.skipIf(!TEST_DB)("IP du client (intégration)", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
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
            TRUST_PROXY: "1",
            CLIENT_IP_HEADER: "CF-Connecting-IP",
            IP_STORAGE: "full",
            CLICK_PROTECTION: "false",
            THREAT_FEEDS: "none",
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

    it("le clic garde l'IP posée par le proxy de bord, pas celle du dernier saut", async () => {
        const code = `cip-${Date.now().toString(36)}`;
        const created = await app.inject({ method: "POST", url: "/api/links", headers: auth, payload: { targetUrl: "https://example.com/ip", alias: code } });
        expect(created.statusCode).toBe(201);

        const res = await app.inject({
            method: "GET",
            url: `/${code}`,
            remoteAddress: "10.20.30.40",
            headers: {
                "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0 Safari/537.36",
                "x-forwarded-for": "198.51.100.9, 10.1.2.3",
                "cf-connecting-ip": "203.0.113.7",
            },
        });
        expect(res.statusCode).toBe(302);

        const clicks = await app.inject({ method: "GET", url: `/api/links/${code}/clicks`, headers: auth });
        const items = clicks.json<{ items: { ip: string | null }[] }>().items;
        expect(items[0]?.ip).toBe("203.0.113.7");
    });
});
