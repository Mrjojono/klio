import type { HostingState, IDomainHosting, Logger } from "../../domain/services";

const API = "https://api.render.com/v1";
const TIMEOUT_MS = 10_000;

type RenderDomain = { id: string; name: string; verificationStatus?: string };

/**
 * Domaines personnalisés servis en HTTPS par Render : un domaine vérifié par Klio est ajouté
 * au service web, Render vérifie le CNAME et émet le certificat. Clé : RENDER_API_KEY ;
 * service : RENDER_SERVICE_ID (posé par Render dans chaque service).
 */
export class RenderDomainHosting implements IDomainHosting {
    constructor(
        private readonly apiKey: string,
        private readonly serviceId: string,
        private readonly logger: Logger,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async attach(hostname: string): Promise<HostingState> {
        try {
            let domain = await this.find(hostname);
            if (!domain) {
                const res = await this.call("POST", "/custom-domains", { name: hostname });
                if (!res.ok && res.status !== 409) return { status: "error", error: await this.reason(res) };
                domain = await this.find(hostname);
            }
            if (!domain) return { status: "error", error: "Render did not register the domain" };
            if (domain.verificationStatus === "verified") return { status: "attached", error: null };
            // Render revérifie le CNAME ; le certificat suit la vérification.
            await this.call("POST", `/custom-domains/${encodeURIComponent(domain.id)}/verify`);
            const after = await this.find(hostname);
            return after?.verificationStatus === "verified"
                ? { status: "attached", error: null }
                : { status: "pending", error: "Render is waiting for the CNAME record" };
        } catch (err) {
            this.logger.warn({ err: err instanceof Error ? err.message : err, domain: hostname }, "render domain attach failed");
            return { status: "error", error: "Render API unreachable, will retry" };
        }
    }

    async detach(hostname: string): Promise<void> {
        try {
            const res = await this.call("DELETE", `/custom-domains/${encodeURIComponent(hostname)}`);
            if (!res.ok && res.status !== 404) this.logger.warn({ domain: hostname, status: res.status }, "render domain detach failed");
        } catch (err) {
            this.logger.warn({ err: err instanceof Error ? err.message : err, domain: hostname }, "render domain detach failed");
        }
    }

    private async find(hostname: string): Promise<RenderDomain | null> {
        const res = await this.call("GET", `/custom-domains/${encodeURIComponent(hostname)}`);
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`Render API ${res.status}`);
        return (await res.json()) as RenderDomain;
    }

    /** Message lisible de Render (quota de domaines, moyen de paiement…), sans le corps brut. */
    private async reason(res: Response): Promise<string> {
        try {
            const body = (await res.json()) as { message?: string };
            if (body.message) return `Render: ${body.message.slice(0, 200)}`;
        } catch {
            // corps absent ou non JSON
        }
        return `Render refused the domain (HTTP ${res.status})`;
    }

    private call(method: string, path: string, body?: unknown) {
        return this.fetchImpl(`${API}/services/${encodeURIComponent(this.serviceId)}${path}`, {
            method,
            headers: {
                authorization: `Bearer ${this.apiKey}`,
                accept: "application/json",
                ...(body ? { "content-type": "application/json" } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    }
}
