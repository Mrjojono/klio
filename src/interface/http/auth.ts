import type { FastifyReply, FastifyRequest } from "fastify";
import type { Authenticator, Credentials, Identity } from "../../application/accounts/Authenticator";
import { roleAtLeast, type Principal, type WorkspaceRole } from "../../domain/entities/Account";
import { ForbiddenError } from "../../domain/errors";
import { errorBody } from "./errors";

export const SESSION_COOKIE = "klio_session";
/** En-tête exigé pour les écritures authentifiées par cookie : impose un preflight CORS (anti-CSRF). */
export const CSRF_HEADER = "x-requested-with";
/** Workspace visé par la requête (id ou slug). `?workspace=` en GET pour SSE et téléchargements. */
export const WORKSPACE_HEADER = "x-klio-workspace";

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

declare module "fastify" {
    interface FastifyRequest {
        identity: Identity;
        principal: Principal;
    }
    interface FastifyContextConfig {
        /** Rôle minimal (défaut : VIEWER en lecture, MEMBER en écriture). */
        role?: WorkspaceRole;
        /** Réservé au super-admin (flux, ancrage, contrat). */
        platform?: boolean;
        /** La route n'agit sur aucun workspace (liste ou création de workspaces). */
        noWorkspace?: boolean;
    }
}

function providedKey(req: FastifyRequest): string | null {
    const auth = req.headers.authorization;
    if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
    const header = req.headers["x-api-key"];
    if (typeof header === "string") return header;
    // EventSource et les liens de téléchargement ne peuvent pas envoyer d'en-tête.
    if (req.method === "GET") {
        const key = (req.query as Record<string, unknown> | undefined)?.api_key;
        if (typeof key === "string") return key;
    }
    return null;
}

function requestedWorkspace(req: FastifyRequest): string | null {
    const header = req.headers[WORKSPACE_HEADER];
    if (typeof header === "string" && header) return header;
    if (req.method === "GET") {
        const ws = (req.query as Record<string, unknown> | undefined)?.workspace;
        if (typeof ws === "string" && ws) return ws;
    }
    return null;
}

export function readCookie(req: FastifyRequest, name: string): string | null {
    for (const part of (req.headers.cookie ?? "").split(";")) {
        const [k, ...v] = part.trim().split("=");
        if (k === name) return decodeURIComponent(v.join("="));
    }
    return null;
}

export function credentials(req: FastifyRequest): Credentials {
    return { token: providedKey(req), session: readCookie(req, SESSION_COOKIE) };
}

/**
 * Authentifie chaque requête de /api, choisit le workspace et vérifie le rôle.
 * Clé d'API (Bearer, x-api-key, ?api_key en GET), cookie de session de la console,
 * ou mode ouvert tant qu'il n'y a ni ADMIN_API_KEY ni compte.
 */
export function authGuard(auth: Authenticator) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
        const creds = credentials(req);
        const identity = await auth.identify(creds);
        req.identity = identity;

        const bySession = !creds.token && identity.kind !== "open";
        if (bySession && UNSAFE.has(req.method) && !req.headers[CSRF_HEADER]) {
            return reply.code(403).send(errorBody("CSRF", `Header ${CSRF_HEADER} required for cookie sessions`));
        }

        const config = req.routeOptions.config;
        if (config.platform && !identity.superAdmin) throw new ForbiddenError("Platform administrators only");
        if (config.noWorkspace) return;

        req.principal = await auth.principal(identity, requestedWorkspace(req));
        const min = config.role ?? (UNSAFE.has(req.method) ? "MEMBER" : "VIEWER");
        if (!roleAtLeast(req.principal.role, min)) throw new ForbiddenError(`This action needs the ${min} role`);
    };
}

/** Retire la clé des URL journalisées. */
export function redactUrl(url: string): string {
    return url.replace(/([?&]api_key=)[^&]*/g, "$1[redacted]");
}
