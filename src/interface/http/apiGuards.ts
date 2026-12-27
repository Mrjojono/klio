import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";

/**
 * Version de l'API. `/api/v1/...` est l'adresse stable ; `/api/...` reste un alias de la
 * version courante. Une rupture de contrat ouvrira `/api/v2` à côté.
 */
export const API_VERSION = "1";

export function rewriteVersionedUrl(url: string): string {
    return url.replace(/^\/api\/v1(?=\/|\?|$)/, "/api");
}

// --- IP du client ---------------------------------------------------------------------

/**
 * Derrière un proxy de bord qui pose l'IP du client dans son propre en-tête (Cloudflare :
 * `cf-connecting-ip`), cette IP remplace X-Forwarded-For. Avec `TRUST_PROXY=1`, `req.ip`
 * devient alors l'IP réelle partout : journaux, limites de débit, géolocalisation, hachage.
 * Sans en-tête valide, la requête n'est pas modifiée.
 */
export function applyClientIpHeader(headers: Record<string, string | string[] | undefined>, header: string | undefined): void {
    if (!header) return;
    const raw = headers[header];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    if (value && isIP(value)) headers["x-forwarded-for"] = value;
}

// --- Quota par workspace ---------------------------------------------------------------

/**
 * Quota de requêtes par workspace et par minute (en plus de la limite par IP). Le
 * super-admin n'est pas compté. Fenêtre fixe dans Redis : simple et partagée.
 */
export function workspaceQuota(redis: Redis, perMinute: number) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
        const p = req.principal;
        if (!p || p.superAdmin || perMinute <= 0) return;
        const window = Math.floor(Date.now() / 60_000);
        const key = `klio:quota:${p.workspaceId}:${window}`;
        let used: number;
        try {
            used = await redis.incr(key);
            if (used === 1) await redis.expire(key, 70);
        } catch (err) {
            // Un quota n'est pas une protection : Redis en panne ne doit pas fermer l'API.
            req.log.error({ err }, "workspace quota not counted");
            return;
        }
        reply.header("x-ratelimit-limit", perMinute);
        reply.header("x-ratelimit-remaining", Math.max(0, perMinute - used));
        if (used > perMinute) {
            const retry = 60 - Math.floor((Date.now() / 1000) % 60);
            reply.header("retry-after", retry);
            return reply.code(429).send({
                error: "WORKSPACE_QUOTA",
                message: `This workspace is limited to ${perMinute} API requests per minute`,
            });
        }
    };
}

// --- Clés d'idempotence ------------------------------------------------------------------

export const IDEMPOTENCY_HEADER = "idempotency-key";
const TTL_SECONDS = 24 * 3600;
const LOCK_SECONDS = 60;
const KEY_PATTERN = /^[A-Za-z0-9_\-.:]{8,128}$/;

type Stored = { hash: string; status: number; body: string; contentType: string | null };

declare module "fastify" {
    interface FastifyRequest {
        idempotencyKey?: string;
        idempotencyHash?: string;
    }
}

function requestHash(req: FastifyRequest): string {
    return createHash("sha256")
        .update(`${req.method} ${req.routeOptions.url ?? req.url}\n${JSON.stringify(req.params ?? {})}\n${JSON.stringify(req.body ?? null)}`)
        .digest("hex");
}

/**
 * `Idempotency-Key` sur les écritures (POST, PATCH, PUT, DELETE) : la même clé avec la
 * même requête renvoie la première réponse pendant 24 h, sans refaire l'opération. Même
 * clé, autre requête : 422. Requête encore en cours : 409. Les erreurs 5xx ne sont pas
 * gardées, pour qu'un nouvel essai soit possible.
 */
export function idempotency(redis: Redis) {
    const storeKey = (req: FastifyRequest, key: string) => `klio:idem:${req.principal?.workspaceId ?? "-"}:${req.principal?.apiKeyId ?? req.principal?.userId ?? "-"}:${key}`;

    const preHandler = async (req: FastifyRequest, reply: FastifyReply) => {
        if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
        const raw = req.headers[IDEMPOTENCY_HEADER];
        if (raw === undefined) return;
        const key = Array.isArray(raw) ? raw[0]! : raw;
        if (!KEY_PATTERN.test(key)) {
            return reply.code(400).send({ error: "VALIDATION_ERROR", message: "Idempotency-Key: 8 to 128 characters [A-Za-z0-9_-.:]" });
        }
        const hash = requestHash(req);
        const k = storeKey(req, key);
        const existing = await redis.get(k);
        if (existing) {
            if (existing === "pending") {
                return reply.code(409).send({ error: "CONFLICT", message: "A request with this Idempotency-Key is still in progress" });
            }
            const stored = JSON.parse(existing) as Stored;
            if (stored.hash !== hash) {
                return reply.code(422).send({ error: "IDEMPOTENCY_MISMATCH", message: "This Idempotency-Key was used for a different request" });
            }
            reply.header("idempotent-replayed", "true");
            if (stored.contentType) reply.header("content-type", stored.contentType);
            return reply.code(stored.status).send(stored.body);
        }
        const locked = await redis.set(k, "pending", "EX", LOCK_SECONDS, "NX");
        if (!locked) {
            return reply.code(409).send({ error: "CONFLICT", message: "A request with this Idempotency-Key is still in progress" });
        }
        req.idempotencyKey = k;
        req.idempotencyHash = hash;
    };

    const onSend = async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
        const k = req.idempotencyKey;
        if (!k) return payload;
        req.idempotencyKey = undefined;
        if (reply.statusCode >= 500 || typeof payload !== "string") {
            await redis.del(k);
            return payload;
        }
        const ct = reply.getHeader("content-type");
        const stored: Stored = { hash: req.idempotencyHash!, status: reply.statusCode, body: payload, contentType: ct ? String(ct) : null };
        await redis.set(k, JSON.stringify(stored), "EX", TTL_SECONDS);
        return payload;
    };

    return { preHandler, onSend };
}
