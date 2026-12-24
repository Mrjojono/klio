/** Adresses de webhook du workspace (ADR-020) : tous les liens, événements choisis. */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import { buildApp } from "../../src/interface/http/app";
import { RecordingJobs } from "../helpers/fakes";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "workspace-webhooks-test-admin-key";

describe.skipIf(!TEST_DB)("webhooks du workspace", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
    const calls: { url: string; secret: string; type: string }[] = [];
    let answer = 200;
    const jobs = new RecordingJobs();
    const run = Date.now().toString(36);
    let workspaceId = "";
    let otherId = "";

    const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, ws = workspaceId) =>
        app.inject({
            method,
            url,
            headers: { authorization: `Bearer ${ADMIN_KEY}`, "x-klio-workspace": ws, ...(payload ? { "content-type": "application/json" } : {}) },
            payload,
        });
    /** Exécute les livraisons en attente, comme le worker au dernier essai. */
    const flush = async () => {
        for (const job of jobs.jobs.splice(0)) {
            if (job.name === "webhook.deliver") await c.useCases.deliverWebhook.execute({ deliveryId: (job.payload as { deliveryId: string }).deliveryId, finalAttempt: true });
        }
    };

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
            webhookPolicy: { assertAllowed: async () => {} },
            webhookTransport: {
                send: async ({ url, secret, payload }) => {
                    calls.push({ url, secret, type: payload.type });
                    return { statusCode: answer };
                },
            },
        });
        app = await buildApp(c, { rateLimit: false });
        workspaceId = (await c.prisma.workspace.create({ data: { name: `Ws ${run}`, slug: `wsh-${run}` } })).id;
        otherId = (await c.prisma.workspace.create({ data: { name: `Other ${run}`, slug: `wsh-other-${run}` } })).id;
    });

    afterAll(async () => {
        await c?.prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherId] } } });
        await app?.close();
        await c?.close();
    });

    it("reçoit les événements choisis de tous les liens, à côté du webhook du lien", async () => {
        const created = await call("POST", "/api/workspace/webhooks", { url: "https://hub.example.com/in?token=t0", events: ["conversion.created", "link.disabled"] });
        expect(created.statusCode).toBe(201);
        const endpoint = created.json<{ id: string; secret: string }>();
        expect((await call("GET", "/api/workspace/webhooks")).json<{ items: object[] }>().items[0]).not.toHaveProperty("secret");

        // L'autre workspace ne la voit ni ne la modifie.
        expect((await call("GET", "/api/workspace/webhooks", undefined, otherId)).json<{ items: object[] }>().items).toEqual([]);
        expect((await call("PATCH", `/api/workspace/webhooks/${endpoint.id}`, { enabled: false }, otherId)).statusCode).toBe(404);

        await call("POST", "/api/links", { targetUrl: "https://example.com/w", alias: `wsl-${run}` });
        const link = await c.prisma.link.findFirstOrThrow({ where: { workspaceId } });
        const domainLink = (await c.repos.links.findById(link.id))!;
        await c.emitter.emit(domainLink, "link.disabled", { reason: "max_clicks" });
        await c.emitter.emit(domainLink, "link.expired", { reason: "expired" }); // Pas abonné.
        await flush();
        expect(calls).toEqual([{ url: "https://hub.example.com/in?token=t0", secret: endpoint.secret, type: "link.disabled" }]);

        const list = (await call("GET", "/api/webhooks/deliveries")).json<{ items: object[] }>().items;
        expect(list).toMatchObject([{ endpointId: endpoint.id, endpointHost: "hub.example.com", linkCode: `wsl-${run}`, status: "DELIVERED" }]);
        // Le webhook du lien n'est pas concerné.
        expect((await call("GET", `/api/links/wsl-${run}/webhook/deliveries`)).json<{ items: object[] }>().items).toEqual([]);
    });

    it("s'essaie sans lien, signale une panne, et se désactive", async () => {
        const [endpoint] = (await call("GET", "/api/workspace/webhooks")).json<{ items: { id: string }[] }>().items;
        await call("PUT", "/api/workspace/webhook-alerts", { enabled: true, threshold: 2, emailAdmins: false });
        answer = 500;
        for (let i = 0; i < 2; i++) {
            expect((await call("POST", `/api/workspace/webhooks/${endpoint!.id}/test`)).statusCode).toBe(202);
            await flush();
        }
        expect((await call("GET", "/api/webhooks/outages")).json<{ items: object[] }>().items).toMatchObject([
            { endpointId: endpoint!.id, endpointHost: "hub.example.com", code: null, failedCount: 2 },
        ]);

        await call("PATCH", `/api/workspace/webhooks/${endpoint!.id}`, { enabled: false });
        expect((await call("GET", "/api/webhooks/outages")).json<{ items: object[] }>().items).toEqual([]);
        expect((await call("POST", `/api/workspace/webhooks/${endpoint!.id}/test`)).statusCode).toBe(422);

        expect((await call("DELETE", `/api/workspace/webhooks/${endpoint!.id}`)).statusCode).toBe(204);
        expect((await call("GET", "/api/webhooks/deliveries")).json<{ items: object[] }>().items).toEqual([]);
    });
});
