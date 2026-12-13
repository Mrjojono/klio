import { transformMessage } from "../../shared/mime";
import type { SafeLinks } from "../security/SafeLinks";
import { rewriteHtml, rewriteText } from "./links";

/**
 * Réécrit les liens d'un e-mail entrant vers `/s/<jeton>` : chaque clic passera par la
 * vérification de Klio. À placer après la vérification SPF/DKIM/DMARC du serveur mail,
 * puisque modifier le corps invalide la signature DKIM d'origine.
 */
export class RewriteEmailUseCase {
    constructor(private readonly safeLinks: SafeLinks) {}

    execute(raw: Uint8Array): { message: Uint8Array; rewritten: number } {
        let rewritten = 0;
        const map = (url: string) => {
            if (this.safeLinks.unwrapUrl(url) || !this.safeLinks.shouldWrap(url)) return null;
            return this.safeLinks.wrap(url);
        };
        const message = transformMessage(raw, (type, text) => {
            if (type === "text/html") {
                const r = rewriteHtml(text, map);
                rewritten += r.count;
                return r.html;
            }
            const r = rewriteText(text, map);
            rewritten += r.count;
            return r.text;
        });
        return { message, rewritten };
    }
}
