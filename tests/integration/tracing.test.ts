/** Traces (ADR-021) : un span par requête et par tâche, le SQL en enfant, rien de personnel. */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import { startTracing, withSpan } from "../../src/infrastructure/observability/tracing";
import { buildApp } from "../../src/interface/http/app";
import { RecordingJobs } from "../helpers/fakes";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "tracing-test-admin-key-000";

describe.skipIf(!TEST_DB)("traces OpenTelemetry", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
    let tracing: ReturnType<typeof startTracing>;
    const exporter = new InMemorySpanExporter();
    const alias = `trace-${Date.now().toString(36)}`;

    beforeAll(async () => {
        process.env.DATABASE_URL = TEST_DB;
        tracing = startTracing({ enabled: true, serviceName: "klio-test", exporter });
        c = await createContainer(
            loadEnv({
                ...process.env,
                DATABASE_URL: TEST_DB,
                NODE_ENV: "test",
                LOG_LEVEL: "silent",
                ADMIN_API_KEY: ADMIN_KEY,
                GEO_PROVIDER: "none",
                CLICK_PROTECTION: "false",
                THREAT_FEEDS: "none",
                RESOLVE_REDIRECTS: "never",
                KLIO_REGISTRY_ADDRESS: undefined,
                KLIO_REGISTRY_ADMIN_KEY: undefined,
                KLIO_ANCHOR_KEY: undefined,
                KLIO_ANCHOR_SIGNER_URL: undefined,
                KLIO_ANCHOR_ADDRESS: undefined,
            }),
            { jobs: new RecordingJobs(), registry: null, domainAge: null, screenshotter: null },
        );
        app = await buildApp(c, { rateLimit: false });
    });

    afterAll(async () => {
        await c?.prisma.link.deleteMany({ where: { code: alias } });
        await app?.close();
        await c?.close();
        await tracing?.shutdown();
    });

    it("nomme la requête par sa route, y rattache le SQL, et ne garde ni secret ni adresse", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/links?probe=secret-in-query",
            headers: { authorization: `Bearer ${ADMIN_KEY}`, "content-type": "application/json" },
            payload: { targetUrl: "https://example.com/secret-target", alias },
        });
        expect(res.statusCode).toBe(201);
        await app.inject({ method: "GET", url: "/health" });
        await Bun.sleep(100);

        const spans = exporter.getFinishedSpans();
        const request = spans.find((s) => s.name === "POST /api/links");
        expect(request?.attributes["http.response.status_code"]).toBe(201);
        expect(spans.some((s) => s.name.startsWith("prisma:") && s.spanContext().traceId === request!.spanContext().traceId)).toBe(true);
        expect(spans.some((s) => s.name.includes("/health"))).toBe(false);
        const dump = JSON.stringify(spans.map((s) => [s.name, s.attributes, s.events]));
        for (const secret of [ADMIN_KEY, "secret-in-query", "secret-target", "127.0.0.1"]) expect(dump).not.toContain(secret);
    });

    it("note le type d'erreur d'une tâche, pas son message", async () => {
        await expect(withSpan("job demo/fail", {}, async () => Promise.reject(new TypeError("jane@example.com")))).rejects.toThrow();
        const span = exporter.getFinishedSpans().find((s) => s.name === "job demo/fail")!;
        expect(span.attributes["error.type"]).toBe("TypeError");
        expect(JSON.stringify([span.attributes, span.events, span.status])).not.toContain("jane@");
    });
});
