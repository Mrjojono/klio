/** Rapports planifiés (ADR-018) : droits, destinataires, envoi unique. */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { loadEnv } from "../../src/config/env";
import { createContainer, type Container } from "../../src/container";
import type { MailMessage } from "../../src/domain/services";
import { buildApp } from "../../src/interface/http/app";
import { RecordingJobs } from "../helpers/fakes";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ADMIN_KEY = "reports-test-admin-key";
const DAY = 86_400_000;

describe.skipIf(!TEST_DB)("rapports planifiés", () => {
    let c: Container;
    let app: Awaited<ReturnType<typeof buildApp>>;
    const sent: MailMessage[] = [];
    const run = Date.now().toString(36);
    let workspaceId = "";
    let otherWorkspaceId = "";
    let boss = "";
    let outsider = "";
    let linkId = "";
    const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, ws = workspaceId) =>
        app.inject({
            method,
            url,
            headers: { authorization: `Bearer ${ADMIN_KEY}`, "x-klio-workspace": ws, ...(payload ? { "content-type": "application/json" } : {}) },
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
        });
        app = await buildApp(c, { rateLimit: false });
        const make = async (name: string) => (await c.prisma.workspace.create({ data: { name: `${name} ${run}`, slug: `${name}-${run}` } })).id;
        workspaceId = await make("reports");
        otherWorkspaceId = await make("reports-other");
        const user = async (name: string, ws: string) =>
            (await c.prisma.user.create({ data: { email: `${name}-${run}@example.com`, name, passwordHash: "x", memberships: { create: { workspaceId: ws, role: "OWNER" } } } })).id;
        boss = await user("rboss", workspaceId);
        outsider = await user("routsider", otherWorkspaceId);
        linkId = (await call("POST", "/api/links", { targetUrl: "https://example.com/r", alias: `rep-${run}` })).json().id;
    });

    afterAll(async () => {
        await c?.prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
        await c?.prisma.user.deleteMany({ where: { email: { endsWith: `-${run}@example.com` } } });
        await app?.close();
        await c?.close();
    });

    const body = (extra: object = {}) => ({ frequency: "WEEKLY", timeZone: "Africa/Lome", recipientUserIds: [boss], ...extra });

    it("n'envoie qu'aux membres, une seule fois par échéance, avec la période précédente", async () => {
        expect((await call("POST", "/api/report-schedules", body({ recipientUserIds: [outsider] }))).json().error.code).toBe("RECIPIENT_NOT_MEMBER");
        expect((await call("POST", "/api/report-schedules", body({ timeZone: "+02:00" }))).statusCode).toBe(400);
        const created = await call("POST", "/api/report-schedules", body());
        expect(created.statusCode).toBe(201);
        const id = created.json().id as string;
        expect((await call("GET", "/api/report-schedules")).json()).toMatchObject({ emailConfigured: true, items: [{ id, sendHour: 7, recipients: [{ userId: boss }] }] });

        // Un autre workspace ne voit ni ne supprime cet envoi.
        expect((await call("GET", "/api/report-schedules", undefined, otherWorkspaceId)).json().items).toEqual([]);
        expect((await call("DELETE", `/api/report-schedules/${id}`, undefined, otherWorkspaceId)).statusCode).toBe(404);

        const due = new Date((await c.prisma.reportSchedule.findUniqueOrThrow({ where: { id } })).nextRunAt);
        const lastWeek = new Date(due.getTime() - 3 * DAY);
        await c.prisma.clickEvent.createMany({ data: Array.from({ length: 4 }, (_, i) => ({ linkId, userAgent: "t", ipHash: `v${i % 2}`, clickedAt: lastWeek })) });

        const at = new Date(due.getTime() + 60_000);
        expect(await c.useCases.sendDueReports.execute(new Date(due.getTime() - 60_000))).toEqual({ sent: 0, failed: 0 });
        const both = await Promise.all([c.useCases.sendDueReports.execute(at), c.useCases.sendDueReports.execute(at)]);
        expect(both[0].sent + both[1].sent).toBe(1);
        expect(sent).toHaveLength(1);
        expect(sent[0]!.to).toBe(`rboss-${run}@example.com`);
        expect(sent[0]!.subject).toContain("4 clicks");
        expect(sent[0]!.text).toContain("Visitors: 2");
        expect(sent[0]!.text).toContain(`- /rep-${run}: 4 clicks`);
        expect(sent[0]!.text).toContain("https://console.example.com/analytics/report?from=");
        const after = await c.prisma.reportSchedule.findUniqueOrThrow({ where: { id } });
        expect(after.nextRunAt.getTime() - due.getTime()).toBe(7 * DAY);
        expect(after.lastSentAt).not.toBeNull();

        // Le destinataire quitte le workspace : rien ne part, l'échec est noté.
        await c.prisma.membership.deleteMany({ where: { workspaceId, userId: boss } });
        expect(await c.useCases.sendDueReports.execute(new Date(after.nextRunAt.getTime() + 60_000))).toEqual({ sent: 0, failed: 1 });
        expect(sent).toHaveLength(1);
        expect((await call("GET", "/api/report-schedules")).json().items[0].lastError).toContain("No recipient");

        expect((await call("DELETE", `/api/report-schedules/${id}`)).statusCode).toBe(204);
        const audit = await c.prisma.auditEntry.findMany({ where: { workspaceId, kind: "report.changed" } });
        expect(audit).toHaveLength(2);
        expect(JSON.stringify(audit.map((a) => a.payload))).not.toContain("@");
    });
});
