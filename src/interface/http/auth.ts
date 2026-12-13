import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { errorBody } from "./errors";

function digest(value: string): Buffer {
    return createHash("sha256").update(value).digest();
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

/**
 * Clé admin optionnelle : sans ADMIN_API_KEY, l'API de gestion reste ouverte.
 * La redirection et les pages publiques ne passent jamais par ce contrôle.
 */
export function adminGuard(apiKey: string | undefined) {
    const expected = apiKey ? digest(apiKey) : null;
    return async (req: FastifyRequest, reply: FastifyReply) => {
        if (!expected) return;
        const key = providedKey(req);
        if (!key || !timingSafeEqual(digest(key), expected)) {
            return reply
                .code(401)
                .header("www-authenticate", "Bearer")
                .send(errorBody("UNAUTHORIZED", "Missing or invalid API key"));
        }
    };
}

/** Retire la clé des URL journalisées. */
export function redactUrl(url: string): string {
    return url.replace(/([?&]api_key=)[^&]*/g, "$1[redacted]");
}
