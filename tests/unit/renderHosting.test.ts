import { describe, expect, it } from "bun:test";
import { RenderDomainHosting } from "../../src/infrastructure/hosting/RenderDomainHosting";
import { silentLogger } from "../helpers/fakes";

/** API Render simulée : domaines du service, vérification du CNAME à la demande. */
function fakeRender(opts: { cnameOk: boolean; refuse?: { status: number; message: string } }) {
    const domains = new Map<string, { id: string; name: string; verificationStatus: string }>();
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname.replace("/v1/services/srv-test", "");
        calls.push(`${init.method} ${path}`);
        expect((init.headers as Record<string, string>).authorization).toBe("Bearer rnd_test");
        const name = decodeURIComponent(path.split("/")[2] ?? "");
        const found = [...domains.values()].find((d) => d.name === name || d.id === name);
        if (init.method === "GET") return found ? Response.json(found) : new Response(null, { status: 404 });
        if (init.method === "POST" && path === "/custom-domains") {
            if (opts.refuse) return Response.json({ message: opts.refuse.message }, { status: opts.refuse.status });
            const host = JSON.parse(String(init.body)).name;
            domains.set(host, { id: `cdm-${host}`, name: host, verificationStatus: "unverified" });
            return Response.json([domains.get(host)], { status: 201 });
        }
        if (init.method === "POST" && path.endsWith("/verify")) {
            if (found && opts.cnameOk) found.verificationStatus = "verified";
            return new Response(null, { status: 202 });
        }
        if (init.method === "DELETE") {
            if (!found) return new Response(null, { status: 404 });
            domains.delete(found.name);
            return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 500 });
    }) as unknown as typeof fetch;
    return { domains, calls, hosting: new RenderDomainHosting("rnd_test", "srv-test", silentLogger, fetchImpl) };
}

describe("HTTPS des domaines sur Render", () => {
    it("ajoute le domaine, demande la vérification, et le retire", async () => {
        const r = fakeRender({ cnameOk: true });
        expect(await r.hosting.attach("go.acme.com")).toEqual({ status: "attached", error: null });
        expect(r.calls).toContain("POST /custom-domains");
        expect(r.calls).toContain("POST /custom-domains/cdm-go.acme.com/verify");
        // Idempotent : déjà là et vérifié, pas de nouvel ajout.
        const before = r.calls.length;
        expect(await r.hosting.attach("go.acme.com")).toEqual({ status: "attached", error: null });
        expect(r.calls.slice(before)).toEqual(["GET /custom-domains/go.acme.com"]);
        await r.hosting.detach("go.acme.com");
        expect(r.domains.size).toBe(0);
        await r.hosting.detach("go.acme.com"); // absent : sans erreur
    });

    it("CNAME pas encore en place : en attente", async () => {
        const r = fakeRender({ cnameOk: false });
        expect(await r.hosting.attach("go.acme.com")).toMatchObject({ status: "pending" });
    });

    it("refus de Render (quota, paiement) : message lisible", async () => {
        const r = fakeRender({ cnameOk: true, refuse: { status: 402, message: "Add a payment method to add more custom domains" } });
        expect(await r.hosting.attach("go.acme.com")).toEqual({
            status: "error",
            error: "Render: Add a payment method to add more custom domains",
        });
    });

    it("API injoignable : erreur temporaire, sans exception", async () => {
        const down = new RenderDomainHosting("rnd_test", "srv-test", silentLogger, (async () => {
            throw new TypeError("fetch failed");
        }) as unknown as typeof fetch);
        expect(await down.attach("go.acme.com")).toEqual({ status: "error", error: "Render API unreachable, will retry" });
    });
});
