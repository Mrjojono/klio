import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Container } from "../../../container";
import { errorBody } from "../errors";
import { ErrorResponse, LoginResponse, LogoutResponse, SessionResponse } from "../responses";
import { checkApiKey, readCookie, SESSION_COOKIE, SESSION_TTL_MS, type Sessions } from "../auth";

const LoginBody = z.object({ apiKey: z.string().min(1).max(500) });

/** Connexion de la console web : la clé admin est échangée contre un cookie httpOnly. */
export function authRoutes(c: Container, sessions: Sessions | null): FastifyPluginAsyncZod {
    const secure = c.env.PUBLIC_BASE_URL.startsWith("https://");
    const cookie = (value: string, maxAgeS: number) =>
        `${SESSION_COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAgeS}${secure ? "; Secure" : ""}`;

    return async (app) => {
        app.get("/auth/session", { schema: { tags: ["auth"], summary: "État de la session", response: { 200: SessionResponse } } }, async (req) => ({
            required: sessions != null,
            authenticated: sessions == null || sessions.verify(readCookie(req, SESSION_COOKIE)),
        }));

        app.post(
            "/auth/login",
            {
                schema: {
                    tags: ["auth"],
                    summary: "Ouvrir une session (console web)",
                    body: LoginBody,
                    response: { 200: LoginResponse, 401: ErrorResponse },
                },
                config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
            },
            async (req, reply) => {
                if (!sessions || !c.env.ADMIN_API_KEY) return { authenticated: true as const, expiresAt: null };
                if (!checkApiKey(c.env.ADMIN_API_KEY, req.body.apiKey)) {
                    return reply.code(401).send(errorBody("UNAUTHORIZED", "Invalid API key"));
                }
                const { token, expiresAt } = sessions.issue();
                reply.header("set-cookie", cookie(token, SESSION_TTL_MS / 1000));
                return { authenticated: true as const, expiresAt };
            },
        );

        app.post("/auth/logout", { schema: { tags: ["auth"], response: { 200: LogoutResponse } } }, async (_req, reply) => {
            reply.header("set-cookie", cookie("", 0));
            return { authenticated: false as const };
        });
    };
}
