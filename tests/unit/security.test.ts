import { describe, expect, it } from "bun:test";
import { BusinessRuleError } from "../../src/domain/errors";
import { anonymizeIp, IpPrivacy, normalizeIp } from "../../src/infrastructure/security/ip";
import { ScryptPasswordHasher } from "../../src/infrastructure/security/ScryptPasswordHasher";
import { isPrivateIp, WebhookUrlPolicy } from "../../src/infrastructure/security/WebhookUrlPolicy";
import { signWebhook } from "../../src/infrastructure/webhooks/FetchWebhookTransport";
import { adminGuard, redactUrl, Sessions, SESSION_COOKIE } from "../../src/interface/http/auth";

describe("IP", () => {
    it("normalise les IPv4 mappées en IPv6", () => {
        expect(normalizeIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
    });

    it("anonymise IPv4 (/24) et IPv6 (/48)", () => {
        expect(anonymizeIp("203.0.113.77")).toBe("203.0.113.0");
        expect(anonymizeIp("2001:db8:abcd:12:1:2:3:4")).toBe("2001:db8:abcd::");
    });

    it("applique la politique de stockage et un hash stable", () => {
        const full = new IpPrivacy("secret-secret-secret", "full");
        const none = new IpPrivacy("secret-secret-secret", "none");
        expect(full.toStored("203.0.113.77")).toBe("203.0.113.77");
        expect(none.toStored("203.0.113.77")).toBeNull();
        expect(full.hash("203.0.113.77")).toBe(none.hash("::ffff:203.0.113.77"));
        expect(full.hash("203.0.113.77")).toHaveLength(64);
    });
});

describe("protection SSRF", () => {
    it.each([
        ["127.0.0.1", true],
        ["10.1.2.3", true],
        ["172.20.0.1", true],
        ["192.168.1.1", true],
        ["169.254.169.254", true],
        ["100.64.0.1", true],
        ["::1", true],
        ["fd00::1", true],
        ["fe80::1", true],
        ["::ffff:127.0.0.1", true],
        ["8.8.8.8", false],
        ["2606:4700:4700::1111", false],
    ])("%s privée = %p", (ip, expected) => {
        expect(isPrivateIp(ip)).toBe(expected);
    });

    it("refuse un nom de domaine qui résout vers le réseau interne", async () => {
        const policy = new WebhookUrlPolicy(false, async () => ["10.0.0.5"]);
        await expect(policy.assertAllowed("https://internal.example.com/hook")).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it("accepte une adresse publique, refuse les identifiants dans l'URL", async () => {
        const policy = new WebhookUrlPolicy(false, async () => ["93.184.216.34"]);
        await policy.assertAllowed("https://hooks.example.com/x");
        await expect(policy.assertAllowed("https://user:pw@hooks.example.com/")).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it("laisse passer le réseau privé si ALLOW_PRIVATE_WEBHOOK_URLS", async () => {
        await new WebhookUrlPolicy(true).assertAllowed("http://127.0.0.1:3000/hook");
    });
});

describe("signature des webhooks (Standard Webhooks)", () => {
    it("correspond au vecteur de test de la spécification", () => {
        const sig = signWebhook(
            "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
            "msg_p5jXN8AQM9LWM0D4loKWxJek",
            1614265330,
            '{"test": 2432232314}',
        );
        expect(sig).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    });
});

describe("mots de passe", () => {
    it("vérifie le bon mot de passe et rejette les autres", async () => {
        const hasher = new ScryptPasswordHasher();
        const hash = await hasher.hash("hunter22");
        expect(await hasher.verify("hunter22", hash)).toBe(true);
        expect(await hasher.verify("hunter23", hash)).toBe(false);
        expect(await hasher.verify("hunter22", "garbage")).toBe(false);
    });
});

describe("clé admin", () => {
    function fakeReply() {
        const state = { code: 200, body: undefined as unknown };
        const reply = {
            code(c: number) {
                state.code = c;
                return reply;
            },
            header() {
                return reply;
            },
            send(b: unknown) {
                state.body = b;
                return reply;
            },
        };
        return { reply, state };
    }
    const req = (headers: Record<string, string>, query: Record<string, string> = {}, method = "GET") =>
        ({ headers, query, method }) as never;

    it("sans clé configurée, tout passe", async () => {
        const { reply, state } = fakeReply();
        await adminGuard(undefined, null)(req({}), reply as never);
        expect(state.code).toBe(200);
    });

    it("session par cookie : signée, expirée, CSRF sur les écritures", async () => {
        const sessions = new Sessions("0123456789abcdef");
        const guard = adminGuard("0123456789abcdef", sessions);
        const { token } = sessions.issue();
        const expired = sessions.issue(Date.now() - 13 * 3_600_000).token;
        const forged = token.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
        const cookie = (t: string) => ({ cookie: `other=1; ${SESSION_COOKIE}=${t}` });
        const cases: [ReturnType<typeof req>, number][] = [
            [req(cookie(token)), 200],
            [req(cookie(expired)), 401],
            [req(cookie(forged)), 401],
            [req(cookie(token), {}, "POST"), 403],
            [req({ ...cookie(token), "x-requested-with": "klio" }, {}, "POST"), 200],
        ];
        for (const [request, expected] of cases) {
            const { reply, state } = fakeReply();
            await guard(request, reply as never);
            expect(state.code).toBe(expected);
        }
        // Une autre clé admin invalide les sessions existantes.
        expect(new Sessions("another-key-another-key").verify(token)).toBe(false);
    });

    it("avec clé : 401 sans clé ou mauvaise clé, OK avec Bearer, x-api-key ou ?api_key en GET", async () => {
        const guard = adminGuard("0123456789abcdef", null);
        const cases: [ReturnType<typeof req>, number][] = [
            [req({}), 401],
            [req({ authorization: "Bearer wrong-key-wrong-key" }), 401],
            [req({ authorization: "Bearer 0123456789abcdef" }), 200],
            [req({ "x-api-key": "0123456789abcdef" }), 200],
            [req({}, { api_key: "0123456789abcdef" }), 200],
            [req({}, { api_key: "0123456789abcdef" }, "POST"), 401],
        ];
        for (const [request, expected] of cases) {
            const { reply, state } = fakeReply();
            await guard(request, reply as never);
            expect(state.code).toBe(expected);
        }
    });

    it("masque la clé dans les journaux", () => {
        expect(redactUrl("/api/events?link=x&api_key=secret")).toBe("/api/events?link=x&api_key=[redacted]");
    });
});
