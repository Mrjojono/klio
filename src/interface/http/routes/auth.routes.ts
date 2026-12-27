import type { FastifyReply } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Identity } from "../../../application/accounts/Authenticator";
import { MIN_PASSWORD_LENGTH } from "../../../domain/passwordStrength";
import { SESSION_TTL_MS, safeEqual, type SessionSubject } from "../../../application/accounts/tokens";
import type { User } from "../../../domain/entities/Account";
import { TooManyAttemptsError, UnauthorizedError } from "../../../domain/errors";
import type { Container } from "../../../container";
import { credentials, SESSION_COOKIE } from "../auth";
import { presentUser, presentWorkspace } from "../presenters";
import { ErrorResponse, ForgotResponse, LoginResponse, LogoutResponse, SessionResponse } from "../responses";

const Email = z.email().max(254).transform((e) => e.toLowerCase());
const Password = z.string().min(MIN_PASSWORD_LENGTH).max(200);
const Name = z.string().trim().min(1).max(100);

const LoginBody = z.union([
    z.object({ email: Email, password: z.string().min(1).max(200) }),
    /** Clé admin ou clé d'API : la console ouvre une session avec. */
    z.object({ apiKey: z.string().min(1).max(500) }),
]);
const SetupBody = z.object({ email: Email, name: Name, password: Password, adminKey: z.string().max(500).optional() });
const SignupBody = z.object({ email: Email, name: Name, password: Password, workspaceName: Name });
const AcceptBody = z.object({ token: z.string().min(20).max(200), name: Name.optional(), password: z.string().min(1).max(200) });
const PasswordBody = z.object({ currentPassword: z.string().min(1).max(200), newPassword: Password });

const authLimit = { rateLimit: { max: 10, timeWindow: "15 minutes", skipOnError: false } };
/** Connexion : seuls les échecs comptent (10 par quart d'heure et par IP) ; plafond large en plus. */
const loginLimit = { rateLimit: { max: 100, timeWindow: "15 minutes", skipOnError: false } };
const MAX_FAILED_LOGINS = 10;
const FAILED_LOGIN_WINDOW_S = 15 * 60;
const ForgotBody = z.object({ email: Email });
const ResetBody = z.object({ token: z.string().min(20).max(200), password: Password });

/** Connexion, premier compte, inscription, invitations, mot de passe. Hors du garde de /api. */
export function authRoutes(c: Container, options: { throttle: boolean }): FastifyPluginAsyncZod {
    const secure = c.env.PUBLIC_BASE_URL.startsWith("https://");
    const tags = ["auth"];

    function setCookie(reply: FastifyReply, value: string, maxAgeS: number) {
        reply.header(
            "set-cookie",
            `${SESSION_COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAgeS}${secure ? "; Secure" : ""}`,
        );
    }

    function openSession(reply: FastifyReply, subject: SessionSubject, user: User | null, workspaceId: string | null = null) {
        const { token, expiresAt } = c.sessions.issue(subject);
        setCookie(reply, token, SESSION_TTL_MS / 1000);
        return { authenticated: true as const, expiresAt, user: user ? presentUser(user) : null, workspaceId };
    }

    const userSession = (user: User): SessionSubject => ({ kind: "user", userId: user.id, version: user.sessionVersion });

    /** Compte les tentatives ratées ; une connexion réussie est décomptée. */
    async function failureGuard<T>(ip: string, attempt: () => Promise<T>): Promise<T> {
        if (!options.throttle) return attempt();
        const key = `klio:login-failures:${c.ipPrivacy.hash(ip)}`;
        const count = await c.redis.incr(key);
        if (count === 1) await c.redis.expire(key, FAILED_LOGIN_WINDOW_S);
        if (count > MAX_FAILED_LOGINS) throw new TooManyAttemptsError();
        const result = await attempt();
        await c.redis.decr(key);
        return result;
    }

    return async (app) => {
        app.get("/auth/session", { schema: { tags, summary: "Who am I, and which workspaces can I open", response: { 200: SessionResponse } } }, async (req) => {
            const identity = await c.auth.tryIdentify(credentials(req));
            const open = await c.auth.isOpen();
            const setupRequired = await c.useCases.accounts.setupRequired();
            const workspaces = identity ? (await c.useCases.workspaces.list(identity, { limit: 100 })).items : [];
            return {
                required: !open,
                authenticated: identity != null,
                setupRequired,
                setupNeedsAdminKey: setupRequired && Boolean(c.env.ADMIN_API_KEY),
                signupEnabled: c.env.ALLOW_SIGNUP,
                passwordResetEnabled: c.useCases.passwordReset.enabled,
                method: identity?.kind ?? null,
                user: identity?.kind === "user" ? presentUser(identity.user) : null,
                superAdmin: identity?.superAdmin ?? false,
                workspaces: workspaces.map(presentWorkspace),
            };
        });

        app.post(
            "/auth/login",
            { schema: { tags, summary: "Open a console session (e-mail and password, or an API key)", body: LoginBody, response: { 200: LoginResponse, 401: ErrorResponse } }, config: loginLimit },
            async (req, reply) => {
                if ("email" in req.body) {
                    const { email, password } = req.body;
                    const user = await failureGuard(req.ip, () => c.useCases.accounts.login(email, password));
                    return openSession(reply, userSession(user), user);
                }
                const key = req.body.apiKey;
                if (c.env.ADMIN_API_KEY && safeEqual(key, c.env.ADMIN_API_KEY)) return openSession(reply, { kind: "admin" }, null);
                if (await c.auth.isOpen()) return { authenticated: true as const, expiresAt: null, user: null, workspaceId: null };
                // Une clé d'API de workspace reste une clé : pas de session pour elle.
                await failureGuard(req.ip, async () => {
                    throw new UnauthorizedError("Invalid key: sign in with your e-mail, or use the key as a Bearer token");
                });
                throw new UnauthorizedError("Invalid key: sign in with your e-mail, or use the key as a Bearer token");
            },
        );

        app.post(
            "/auth/setup",
            { schema: { tags, summary: "Create the first account (super-admin, owner of the default workspace)", body: SetupBody, response: { 201: LoginResponse } }, config: authLimit },
            async (req, reply) => {
                const user = await c.useCases.accounts.setup(req.body);
                return reply.code(201).send(openSession(reply, userSession(user), user));
            },
        );

        app.post(
            "/auth/signup",
            { schema: { tags, summary: "Create an account and its workspace (when ALLOW_SIGNUP=true)", body: SignupBody, response: { 201: LoginResponse } }, config: authLimit },
            async (req, reply) => {
                const { user, workspace } = await c.useCases.accounts.signup(req.body);
                return reply.code(201).send(openSession(reply, userSession(user), user, workspace.id));
            },
        );

        app.post(
            "/auth/invitations/accept",
            { schema: { tags, summary: "Join a workspace with an invitation token", body: AcceptBody, response: { 200: LoginResponse } }, config: authLimit },
            async (req, reply) => {
                const { user, workspaceId } = await c.useCases.accounts.acceptInvitation(req.body);
                return openSession(reply, userSession(user), user, workspaceId);
            },
        );

        app.post(
            "/auth/password",
            { schema: { tags, summary: "Change your password (closes your other sessions)", body: PasswordBody, response: { 200: LoginResponse } }, config: authLimit },
            async (req, reply) => {
                const identity: Identity | null = await c.auth.tryIdentify(credentials(req));
                if (identity?.kind !== "user") throw new UnauthorizedError("Sign in with your account first");
                const user = await c.useCases.accounts.changePassword(identity.user.id, req.body.currentPassword, req.body.newPassword);
                return openSession(reply, userSession(user), user);
            },
        );

        app.post(
            "/auth/password/forgot",
            { schema: { tags, summary: "E-mail a password reset link (never says whether the account exists)", body: ForgotBody, response: { 202: ForgotResponse } }, config: authLimit },
            async (req, reply) => {
                c.useCases.passwordReset.requestInBackground(req.body.email);
                return reply.code(202).send({ accepted: true });
            },
        );

        app.post(
            "/auth/password/reset",
            { schema: { tags, summary: "Set a new password with the e-mailed token", body: ResetBody, response: { 200: LoginResponse } }, config: authLimit },
            async (req, reply) => {
                const user = await c.useCases.passwordReset.reset(req.body.token, req.body.password);
                return openSession(reply, userSession(user), user);
            },
        );

        app.post("/auth/logout", { schema: { tags, response: { 200: LogoutResponse } } }, async (req, reply) => {
            const { session } = credentials(req);
            if (session) await c.auth.closeSession(session);
            setCookie(reply, "", 0);
            return { authenticated: false as const };
        });
    };
}
