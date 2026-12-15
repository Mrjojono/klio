import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const API_KEY_PREFIX = "klio_";

function digest(value: string): Buffer {
    return createHash("sha256").update(value).digest();
}

/** Comparaison à temps constant, quelle que soit la longueur. */
export function safeEqual(a: string, b: string): boolean {
    return timingSafeEqual(digest(a), digest(b));
}

/** Empreinte stockée des clés d'API et des jetons d'invitation. */
export function tokenHash(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export function newApiKey(): { key: string; prefix: string } {
    const key = `${API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
    return { key, prefix: key.slice(0, API_KEY_PREFIX.length + 6) };
}

export function newInvitationToken(): string {
    return randomBytes(32).toString("base64url");
}

/** Sujet d'une session : un utilisateur (avec sa version de session) ou la clé admin. */
export type SessionSubject = { kind: "user"; userId: string; version: number } | { kind: "admin" };

/**
 * Sessions sans stockage : `v2.<sujet>.<version>.<expiration>.<hmac>`.
 * - Utilisateur : la version suit `User.sessionVersion` ; changer de mot de passe ferme les sessions.
 * - Clé admin : la clé de signature dépend de ADMIN_API_KEY ; changer la clé ferme les sessions.
 */
export class SessionTokens {
    private readonly userKey: Buffer;
    private readonly adminKey: Buffer | null;

    constructor(secret: Buffer, adminApiKey: string | undefined) {
        this.userKey = createHmac("sha256", secret).update("klio:session:user").digest();
        this.adminKey = adminApiKey ? createHmac("sha256", adminApiKey).update("klio:session:admin").digest() : null;
    }

    issue(subject: SessionSubject, now = Date.now()): { token: string; expiresAt: Date } {
        const exp = now + SESSION_TTL_MS;
        const [sub, version] = subject.kind === "admin" ? ["admin", 0] : [subject.userId, subject.version];
        const body = `v2.${sub}.${version}.${exp}`;
        const key = subject.kind === "admin" ? this.adminKey : this.userKey;
        if (!key) throw new Error("Admin sessions need ADMIN_API_KEY");
        return { token: `${body}.${this.sign(key, body)}`, expiresAt: new Date(exp) };
    }

    verify(token: string | null, now = Date.now()): SessionSubject | null {
        const parts = token?.split(".") ?? [];
        if (parts.length !== 5 || parts[0] !== "v2") return null;
        const [, sub, version, exp, sig] = parts as [string, string, string, string, string];
        if (!/^\d+$/.test(exp) || Number(exp) < now || !/^\d+$/.test(version)) return null;
        const key = sub === "admin" ? this.adminKey : this.userKey;
        if (!key || !safeEqual(sig, this.sign(key, `v2.${sub}.${version}.${exp}`))) return null;
        return sub === "admin" ? { kind: "admin" } : { kind: "user", userId: sub, version: Number(version) };
    }

    private sign(key: Buffer, body: string): string {
        return createHmac("sha256", key).update(body).digest("base64url");
    }
}
