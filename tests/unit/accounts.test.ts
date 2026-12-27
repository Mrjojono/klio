import { beforeEach, describe, expect, it } from "bun:test";
import { Accounts } from "../../src/application/accounts/Accounts";
import { Authenticator } from "../../src/application/accounts/Authenticator";
import { SessionTokens } from "../../src/application/accounts/tokens";
import { InvitationMailer } from "../../src/application/accounts/InvitationMailer";
import { WorkspaceAdmin } from "../../src/application/accounts/WorkspaceAdmin";
import { DEFAULT_WORKSPACE_ID, type Principal } from "../../src/domain/entities/Account";
import type { MailMessage } from "../../src/domain/services";
import { ScryptPasswordHasher } from "../../src/infrastructure/security/ScryptPasswordHasher";
import { authGuard, SESSION_COOKIE } from "../../src/interface/http/auth";
import { PasswordPolicy } from "../../src/application/accounts/PasswordPolicy";
import { rules } from "../helpers/rules";
import { InMemoryAccounts, silentLogger } from "../helpers/fakes";

const ADMIN_KEY = "0123456789abcdef";
const SECRET = Buffer.alloc(32, 7);
const passwords = new ScryptPasswordHasher();

function setup(opts: { adminKey?: string; allowSignup?: boolean } = {}) {
    // `adminKey: undefined` explicite = pas de clé admin.
    const adminKey = "adminKey" in opts ? opts.adminKey : ADMIN_KEY;
    const allowSignup = opts.allowSignup ?? false;
    const repo = new InMemoryAccounts();
    const sessions = new SessionTokens(SECRET, adminKey);
    const auth = new Authenticator(repo, sessions, adminKey);
    const accounts = new Accounts(repo, passwords, auth, new PasswordPolicy(() => rules.passwordWords), { adminApiKey: adminKey, allowSignup });
    const admin = new WorkspaceAdmin(repo);
    return { repo, sessions, auth, accounts, admin };
}

describe("sessions", () => {
    it("signées, expirées, liées à la version du compte et à la clé admin", () => {
        const sessions = new SessionTokens(SECRET, ADMIN_KEY);
        const user = sessions.issue({ kind: "user", userId: "u1", version: 3 }).token;
        expect(sessions.verify(user)).toEqual({ kind: "user", userId: "u1", version: 3 });
        expect(sessions.verify(user.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBeNull();
        expect(sessions.verify(sessions.issue({ kind: "user", userId: "u1", version: 3 }, Date.now() - 13 * 3_600_000).token)).toBeNull();
        // Le sujet ne peut pas être changé sans casser la signature.
        expect(sessions.verify(user.replace("u1", "u2"))).toBeNull();

        const admin = sessions.issue({ kind: "admin" }).token;
        expect(sessions.verify(admin)).toEqual({ kind: "admin" });
        // Changer la clé admin ferme les sessions admin, pas les sessions de compte.
        const rotated = new SessionTokens(SECRET, "another-key-another-key");
        expect(rotated.verify(admin)).toBeNull();
        expect(rotated.verify(user)).not.toBeNull();
    });
});

describe("authentification", () => {
    it("mode ouvert tant qu'il n'y a ni clé admin ni compte", async () => {
        const { auth, accounts } = setup({ adminKey: undefined });
        expect(await auth.identify({ token: null, session: null })).toEqual({ kind: "open", superAdmin: true });
        const p = await auth.principal({ kind: "open", superAdmin: true }, null);
        expect(p).toMatchObject({ workspaceId: DEFAULT_WORKSPACE_ID, role: "OWNER" });

        await accounts.setup({ email: "Joan@Example.com", name: "Joan", password: "correct horse battery" });
        await expect(auth.identify({ token: null, session: null })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("premier compte : exige la clé admin si elle existe, une seule fois", async () => {
        const { accounts, repo } = setup();
        const input = { email: "a@example.com", name: "A", password: "correct horse battery" };
        await expect(accounts.setup(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
        const user = await accounts.setup({ ...input, adminKey: ADMIN_KEY });
        expect(user.superAdmin).toBe(true);
        expect((await repo.findMembership(user.id, DEFAULT_WORKSPACE_ID))?.role).toBe("OWNER");
        await expect(accounts.setup({ ...input, email: "b@example.com", adminKey: ADMIN_KEY })).rejects.toMatchObject({ code: "ALREADY_SET_UP" });
    });

    it("clé admin, clé d'API, session ; une clé révoquée ou d'un autre workspace est refusée", async () => {
        const { auth, admin, repo, sessions, accounts } = setup();
        expect(await auth.identify({ token: ADMIN_KEY, session: null })).toMatchObject({ kind: "admin" });
        await expect(auth.identify({ token: "wrong-key-wrong-key", session: null })).rejects.toMatchObject({ code: "UNAUTHORIZED" });

        const owner = await accounts.setup({ email: "o@example.com", name: "O", password: "correct horse battery", adminKey: ADMIN_KEY });
        const other = await repo.createWorkspace("Other", owner.id);
        const ownerP: Principal = { userId: owner.id, apiKeyId: null, workspaceId: DEFAULT_WORKSPACE_ID, role: "OWNER", superAdmin: true };
        const { key, apiKey } = await admin.createApiKey(ownerP, { name: "ci", role: "VIEWER" });
        expect(key).toStartWith("klio_");
        expect(apiKey.keyHash).not.toContain(key);

        const identity = await auth.identify({ token: key, session: null });
        expect(await auth.principal(identity, null)).toMatchObject({ workspaceId: DEFAULT_WORKSPACE_ID, role: "VIEWER", apiKeyId: apiKey.id });
        await expect(auth.principal(identity, other.id)).rejects.toMatchObject({ code: "FORBIDDEN" });

        await admin.revokeApiKey(ownerP, apiKey.id);
        await expect(auth.identify({ token: key, session: null })).rejects.toMatchObject({ code: "UNAUTHORIZED" });

        // Changer de mot de passe ferme les sessions ouvertes.
        const session = sessions.issue({ kind: "user", userId: owner.id, version: owner.sessionVersion }).token;
        expect(await auth.identify({ token: null, session })).toMatchObject({ kind: "user" });
        await accounts.changePassword(owner.id, "correct horse battery", "another long password");
        await expect(auth.identify({ token: null, session })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("un membre ne voit que ses workspaces (404 pour les autres)", async () => {
        const { auth, repo, accounts } = setup({ adminKey: undefined, allowSignup: true });
        await accounts.setup({ email: "root@example.com", name: "Root", password: "correct horse battery" });
        const { user, workspace } = await accounts.signup({ email: "dev@example.com", name: "Dev", password: "correct horse battery", workspaceName: "Acme" });
        const identity = { kind: "user" as const, user, superAdmin: false };
        expect(await auth.principal(identity, null)).toMatchObject({ workspaceId: workspace.id, role: "OWNER" });
        await expect(auth.principal(identity, DEFAULT_WORKSPACE_ID)).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" });
        await expect(auth.principal(identity, "default")).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" });
        expect(await repo.countOwners(workspace.id)).toBe(1);
    });

    it("inscription fermée par défaut", async () => {
        const { accounts } = setup();
        await expect(accounts.signup({ email: "x@example.com", name: "X", password: "correct horse battery", workspaceName: "X" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
});

describe("rôles", () => {
    let ctx: ReturnType<typeof setup>;
    let owner: Principal;

    beforeEach(async () => {
        ctx = setup();
        const user = await ctx.accounts.setup({ email: "o@example.com", name: "O", password: "correct horse battery", adminKey: ADMIN_KEY });
        owner = { userId: user.id, apiKeyId: null, workspaceId: DEFAULT_WORKSPACE_ID, role: "OWNER", superAdmin: true };
    });

    it("invitation : envoyée par e-mail, lien de la console configurée, nom échappé", async () => {
        const { repo } = ctx;
        const sent: MailMessage[] = [];
        const config = { from: "klio@example.com", consoleUrl: "https://console.example.com" };
        const send = async (m: MailMessage) => void sent.push(m);
        const admin = new WorkspaceAdmin(repo, new InvitationMailer({ send }, config, silentLogger));
        await repo.renameWorkspace(owner.workspaceId, "<b>Acme</b>\r\nBcc: x@example.com");

        const { token, emailed } = await admin.invite(owner, "new@example.com", "MEMBER");
        expect(emailed).toBe(true);
        expect(sent[0]).toMatchObject({ to: "new@example.com", from: "klio@example.com" });
        expect(sent[0]!.text).toContain(`https://console.example.com/invite?token=${encodeURIComponent(token)}`);
        expect(sent[0]!.subject).not.toMatch(/[\r\n]/);
        expect(sent[0]!.html).toContain("&lt;b&gt;Acme");
        expect(sent[0]!.html).not.toContain("<b>");

        // Panne d'envoi ou envoi non configuré : l'invitation existe quand même.
        const down = new InvitationMailer({ send: () => Promise.reject(new Error("timeout")) }, config, silentLogger);
        expect(await new WorkspaceAdmin(repo, down).invite(owner, "b@example.com", "MEMBER")).toMatchObject({ emailed: false });
        const noConsole = new InvitationMailer({ send }, { from: config.from }, silentLogger);
        expect(await new WorkspaceAdmin(repo, noConsole).invite(owner, "c@example.com", "MEMBER")).toMatchObject({ emailed: false });
        expect(sent).toHaveLength(1);
    });

    it("invitation renvoyée : nouveau lien, l'ancien ne marche plus, rôle respecté", async () => {
        const first = await ctx.admin.invite(owner, "again@example.com", "MEMBER");
        const second = await ctx.admin.resendInvitation(owner, first.invitation.id, new Date(Date.now() + 86_400_000));
        expect(second.invitation.expiresAt.getTime()).toBeGreaterThan(Date.now() + 7 * 86_400_000);
        const input = { name: "New", password: "correct horse battery" };
        await expect(ctx.accounts.acceptInvitation({ token: first.token, ...input })).rejects.toMatchObject({ code: "INVITATION_NOT_FOUND" });
        await ctx.accounts.acceptInvitation({ token: second.token, ...input });
        await expect(ctx.admin.resendInvitation(owner, first.invitation.id)).rejects.toMatchObject({ code: "INVITATION_NOT_FOUND" });

        const forOwner = await ctx.admin.invite(owner, "boss@example.com", "OWNER");
        const adminP: Principal = { ...owner, role: "ADMIN" };
        await expect(ctx.admin.resendInvitation(adminP, forOwner.invitation.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(ctx.admin.resendInvitation({ ...owner, workspaceId: "other" }, forOwner.invitation.id)).rejects.toMatchObject({ code: "INVITATION_NOT_FOUND" });
    });

    it("invitation : nouveau compte, rôle donné, jeton à usage unique", async () => {
        const { token } = await ctx.admin.invite(owner, "new@example.com", "MEMBER");
        const { user, workspaceId } = await ctx.accounts.acceptInvitation({ token, name: "New", password: "correct horse battery" });
        expect(workspaceId).toBe(DEFAULT_WORKSPACE_ID);
        expect((await ctx.repo.findMembership(user.id, DEFAULT_WORKSPACE_ID))?.role).toBe("MEMBER");
        await expect(ctx.accounts.acceptInvitation({ token, name: "New", password: "correct horse battery" })).rejects.toMatchObject({ code: "INVITATION_NOT_FOUND" });
    });

    it("un admin ne donne pas plus que son rôle ; un viewer ne gère rien ; il reste toujours un owner", async () => {
        const adminP: Principal = { ...owner, userId: "admin-user", role: "ADMIN", superAdmin: false };
        await expect(ctx.admin.invite(adminP, "x@example.com", "OWNER")).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(ctx.admin.createApiKey(adminP, { name: "k", role: "OWNER" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect((await ctx.admin.createApiKey(adminP, { name: "k", role: "ADMIN" })).apiKey.role).toBe("ADMIN");

        const viewer: Principal = { ...owner, role: "VIEWER", superAdmin: false };
        await expect(ctx.admin.apiKeys(viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });

        await expect(ctx.admin.changeRole(owner, owner.userId!, "MEMBER")).rejects.toMatchObject({ code: "LAST_OWNER" });
        await expect(ctx.admin.removeMember(owner, owner.userId!)).rejects.toMatchObject({ code: "LAST_OWNER" });
    });

    it("garde HTTP : rôle par défaut selon la méthode, routes de plateforme, CSRF des sessions", async () => {
        const { auth, sessions, admin } = ctx;
        const { key } = await admin.createApiKey(owner, { name: "viewer", role: "VIEWER" });
        const session = sessions.issue({ kind: "user", userId: owner.userId!, version: 0 }).token;
        const guard = authGuard(auth);
        const run = async (headers: Record<string, string>, method: string, config: Record<string, unknown> = {}) => {
            const state = { code: 200 };
            const reply = { code: (c: number) => ((state.code = c), reply), send: () => reply, header: () => reply };
            const req = { headers, method, query: {}, routeOptions: { config } } as never;
            try {
                await guard(req, reply as never);
            } catch (err) {
                return (err as { code: string }).code;
            }
            return state.code;
        };
        const bearer = { authorization: `Bearer ${key}` };
        expect(await run(bearer, "GET")).toBe(200);
        expect(await run(bearer, "POST")).toBe("FORBIDDEN");
        expect(await run({ authorization: `Bearer ${ADMIN_KEY}` }, "POST", { platform: true })).toBe(200);
        expect(await run(bearer, "GET", { platform: true })).toBe("FORBIDDEN");
        const cookie = { cookie: `other=1; ${SESSION_COOKIE}=${session}` };
        expect(await run(cookie, "POST")).toBe(403);
        expect(await run({ ...cookie, "x-requested-with": "klio" }, "POST")).toBe(200);
        expect(await run({}, "GET")).toBe("UNAUTHORIZED");
    });
});

describe("quota par workspace", () => {
    it("compte par workspace et par minute, répond 429 au-delà, ignore le super-admin", async () => {
        const { workspaceQuota } = await import("../../src/interface/http/apiGuards");
        const counts = new Map<string, number>();
        const redis = {
            async incr(k: string) {
                counts.set(k, (counts.get(k) ?? 0) + 1);
                return counts.get(k)!;
            },
            async expire() {
                return 1;
            },
        };
        const hook = workspaceQuota(redis as never, 2);
        const call = async (principal: object) => {
            const r = { code: 200, headers: {} as Record<string, unknown> };
            const reply = {
                header: (k: string, v: unknown) => void (r.headers[k] = v),
                code: (c: number) => ({ send: () => void (r.code = c) }),
            };
            await hook({ principal } as never, reply as never);
            return r;
        };
        const member = { workspaceId: "w1", superAdmin: false };
        expect((await call(member)).code).toBe(200);
        expect((await call(member)).headers["x-ratelimit-remaining"]).toBe(0);
        expect((await call(member)).code).toBe(429);
        expect((await call({ workspaceId: "w2", superAdmin: false })).code).toBe(200);
        expect((await call({ workspaceId: "w1", superAdmin: true })).code).toBe(200);
    });
});
