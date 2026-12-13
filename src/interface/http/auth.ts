import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { errorBody } from "./errors";

export const SESSION_COOKIE = "klio_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** En-tête exigé pour les écritures authentifiées par cookie : impose un preflight CORS (anti-CSRF). */
export const CSRF_HEADER = "x-requested-with";

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function digest(value: string): Buffer {
    return createHash("sha256").update(value).digest();
}

function safeEqual(a: string, b: string): boolean {
    return timingSafeEqual(digest(a), digest(b));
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

export function readCookie(req: FastifyRequest, name: string): string | null {
    for (const part of (req.headers.cookie ?? "").split(";")) {
        const [k, ...v] = part.trim().split("=");
        if (k === name) return decodeURIComponent(v.join("="));
    }
    return null;
}

/**
 * Sessions sans stockage : `v1.<expiration>.<hmac>`, signées avec une clé dérivée de
 * ADMIN_API_KEY. Changer la clé admin invalide donc toutes les sessions.
 */
export class Sessions {
    private readonly key: Buffer;

    constructor(apiKey: string) {
        this.key = createHmac("sha256", apiKey).update("klio:session").digest();
    }

    issue(now = Date.now()): { token: string; expiresAt: Date } {
        const exp = now + SESSION_TTL_MS;
        return { token: `v1.${exp}.${this.sign(exp)}`, expiresAt: new Date(exp) };
    }

    verify(token: string | null, now = Date.now()): boolean {
        const [v, exp, sig] = token?.split(".") ?? [];
        if (v !== "v1" || !exp || !sig || Number(exp) < now) return false;
        return safeEqual(sig, this.sign(Number(exp)));
    }

    private sign(exp: number): string {
        return createHmac("sha256", this.key).update(`v1.${exp}`).digest("base64url");
    }
}

function unauthorized(reply: FastifyReply, message = "Missing or invalid API key") {
    return reply.code(401).header("www-authenticate", "Bearer").send(errorBody("UNAUTHORIZED", message));
}

/**
 * Clé admin optionnelle : sans ADMIN_API_KEY, l'API de gestion reste ouverte.
 * Accepte la clé (scripts, intégrations) ou le cookie de session (console web).
 */
export function adminGuard(apiKey: string | undefined, sessions: Sessions | null) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
        if (!apiKey) return;
        const key = providedKey(req);
        if (key) return safeEqual(key, apiKey) ? undefined : unauthorized(reply);
        if (!sessions?.verify(readCookie(req, SESSION_COOKIE))) return unauthorized(reply);
        if (UNSAFE.has(req.method) && !req.headers[CSRF_HEADER]) {
            return reply.code(403).send(errorBody("CSRF", `Header ${CSRF_HEADER} required for cookie sessions`));
        }
    };
}

export function checkApiKey(apiKey: string, candidate: string): boolean {
    return safeEqual(candidate, apiKey);
}

/** Retire la clé des URL journalisées. */
export function redactUrl(url: string): string {
    return url.replace(/([?&]api_key=)[^&]*/g, "$1[redacted]");
}
