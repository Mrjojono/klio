/** Webhooks en panne (ADR-019) : une alerte par panne, refermée à la première réussite. */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import type { MailMessage } from "../../src/domain/services";
import { buildApp } from "../../src/interface/http/app";
import { RecordingJobs } from "../helpers/fakes";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "webhook-alerts-test-admin-key";

describe.skipIf(!TEST_DB)("webhooks en panne", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
    const sent: MailMessage[] = [];
    let answer = 500;
    const run = Date.now().toString(36);
    let workspaceId = "";
    const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
        app.inject({
            method,
            url,
            headers: { authorization: `Bearer ${ADMIN_KEY}`, "x-klio-workspace": workspaceId, ...(payload ? { "content-type": "application/json" } : {}) },
            payload,
        });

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
            jobs: new RecordingJobs(),
            registry: null,
            domainAge: null,
            screenshotter: null,
            mailer: { send: async (m) => void sent.push(m) },
            webhookPolicy: { assertAllowed: async () => {} },
            webhookTransport: { send: async () => ({ statusCode: answer }) },
        });
        app = await buildApp(c, { rateLimit: false });
        workspaceId = (await c.prisma.workspace.create({ data: { name: `Hooks ${run}`, slug: `hooks-${run}` } })).id;
        await c.prisma.user.create({ data: { email: `hboss-${run}@example.com`, name: "boss", passwordHash: "x", memberships: { create: { workspaceId, role: "OWNER" } } } });
    });

    afterAll(async () => {
        await c?.prisma.workspace.deleteMany({ where: { id: workspaceId } });
        await c?.prisma.user.deleteMany({ where: { email: `hboss-${run}@example.com` } });
        await app?.close();
        await c?.close();
    });

    it("alerte une fois au seuil, suit la panne, la referme quand une livraison passe", async () => {
        expect((await call("GET", "/api/workspace/webhook-alerts")).json<unknown>()).toEqual({ enabled: true, threshold: 5, emailAdmins: true });
        expect((await call("PUT", "/api/workspace/webhook-alerts", { enabled: true, threshold: 2, emailAdmins: true })).statusCode).toBe(200);
        await call("POST", "/api/links", { targetUrl: "https://example.com/h", alias: `hook-${run}` });
        await call("PUT", `/api/links/hook-${run}/webhook`, { url: "https://hooks.example.com/x?token=secret-token" });

        const deliver = async (finalAttempt = true) => {
            const delivery = (await call("POST", `/api/links/hook-${run}/webhook/test`, {})).json();
            await c.useCases.deliverWebhook.execute({ deliveryId: delivery.id, finalAttempt });
        };
        const outages = async () => (await call("GET", "/api/webhooks/outages")).json().items;

        await deliver();
        await deliver(false); // Essai intermédiaire : ne compte pas encore.
        expect(await outages()).toEqual([]);
        await deliver();
        expect(await outages()).toMatchObject([{ code: `hook-${run}`, failedCount: 2, lastStatusCode: 500 }]);
        await deliver();
        expect(await outages()).toMatchObject([{ failedCount: 3 }]);
        expect(sent.map((m) => m.to)).toEqual([`hboss-${run}@example.com`]);
        expect(sent[0]!.text).toContain("failed 2 times in a row");
        expect(sent[0]!.text).not.toContain("secret-token");

        answer = 204;
        await deliver();
        expect(await outages()).toEqual([]);
        // Nouvelle panne : le compte repart de zéro, et une nouvelle alerte part.
        answer = 500;
        await deliver();
        expect(await outages()).toEqual([]);
        await deliver();
        expect(await outages()).toMatchObject([{ failedCount: 2 }]);
        expect(sent).toHaveLength(2);
    });
});
