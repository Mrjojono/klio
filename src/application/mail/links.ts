/** Réécriture et extraction des liens dans le HTML et le texte des e-mails. */

export type UrlMapper = (url: string) => string | null;

const HREF = /(<(?:a|area)\b[^>]*?\shref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
const TEXT_URL = /\bhttps?:\/\/[^\s<>"'`]+/gi;

function decodeEntities(value: string): string {
    return value
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)));
}

function escapeAttr(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Retire la ponctuation de fin de phrase collée à une URL dans du texte. */
function trimTrailing(url: string): string {
    let out = url.replace(/[.,;:!?]+$/, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
        while (out.endsWith(close) && out.split(open).length < out.split(close).length) out = out.slice(0, -1);
    }
    return out;
}

export function rewriteHtml(html: string, map: UrlMapper): { html: string; count: number } {
    let count = 0;
    const out = html.replace(HREF, (whole, prefix: string, dq?: string, sq?: string, bare?: string) => {
        const url = decodeEntities((dq ?? sq ?? bare ?? "").trim());
        const mapped = /^https?:\/\//i.test(url) ? map(url) : null;
        if (!mapped) return whole;
        count++;
        return `${prefix}"${escapeAttr(mapped)}"`;
    });
    return { html: out, count };
}

export function rewriteText(text: string, map: UrlMapper): { text: string; count: number } {
    let count = 0;
    const out = text.replace(TEXT_URL, (match) => {
        const url = trimTrailing(match);
        const mapped = map(url);
        if (!mapped) return match;
        count++;
        return mapped + match.slice(url.length);
    });
    return { text: out, count };
}

export function extractUrls(type: "text/plain" | "text/html", content: string): string[] {
    const urls: string[] = [];
    if (type === "text/html") {
        rewriteHtml(content, (url) => {
            urls.push(url);
            return null;
        });
        // URL visibles dans le texte du HTML (pas seulement les href).
        content = content.replace(/<[^>]+>/g, " ");
    }
    rewriteText(decodeEntities(content), (url) => {
        urls.push(url);
        return null;
    });
    return [...new Set(urls)];
}
