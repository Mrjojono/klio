import type { IScreenshotter } from "../../domain/services";
import type { HttpRedirectResolver } from "./HttpRedirectResolver";

/**
 * Capture d'écran par Gotenberg (Chromium dans son propre conteneur) : le navigateur
 * qui visite la page suspecte n'est pas sur le serveur Klio. Les cibles internes sont refusées.
 */
export class GotenbergScreenshotter implements IScreenshotter {
    constructor(
        private readonly baseUrl: string,
        private readonly guard: Pick<HttpRedirectResolver, "isInternalUrl">,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async capture(url: string): Promise<Uint8Array | null> {
        if (await this.guard.isInternalUrl(url).catch(() => true)) return null;

        const form = new FormData();
        form.set("url", url);
        form.set("width", "1280");
        form.set("height", "800");
        form.set("clip", "true");
        form.set("format", "png");
        form.set("waitDelay", "2s");
        const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/forms/chromium/screenshot/url`, {
            method: "POST",
            body: form,
            signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`Gotenberg responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
        return new Uint8Array(await res.arrayBuffer());
    }
}
