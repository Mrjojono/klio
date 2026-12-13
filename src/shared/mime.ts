/**
 * Lecture et réécriture minimales de messages MIME (RFC 2045/2046/2047).
 *
 * Le message est manipulé en « binaire » (latin1 : un caractère = un octet) pour que
 * tout ce qui n'est pas réécrit ressorte à l'octet près. Seules les parties texte
 * (text/plain, text/html, hors pièces jointes) passent par la fonction de transformation ;
 * une partie modifiée est réencodée en UTF-8 + base64.
 */

export type TextPartType = "text/plain" | "text/html";
export type TextTransform = (type: TextPartType, text: string) => string | null;

type Entity = { headers: string; separator: string; body: string; eol: string };

const MAX_DEPTH = 20;

function splitEntity(raw: string): Entity {
    const match = /\r?\n\r?\n/.exec(raw);
    const eol = /\r\n/.test(raw.slice(0, 2_000)) ? "\r\n" : "\n";
    if (!match) return { headers: raw, separator: "", body: "", eol };
    return {
        headers: raw.slice(0, match.index),
        separator: match[0],
        body: raw.slice(match.index + match[0].length),
        eol,
    };
}

/** En-têtes dépliés : [nom en minuscules, valeur, texte brut avec ses replis]. */
function parseHeaders(block: string): { name: string; value: string; raw: string }[] {
    const out: { name: string; value: string; raw: string }[] = [];
    for (const line of block.split(/(?<=\n)/)) {
        if (/^[ \t]/.test(line) && out.length) {
            const last = out[out.length - 1]!;
            last.raw += line;
            last.value += " " + line.trim();
            continue;
        }
        const colon = line.indexOf(":");
        if (colon <= 0) {
            if (line.trim()) out.push({ name: "", value: "", raw: line });
            continue;
        }
        out.push({ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim(), raw: line });
    }
    return out;
}

function header(block: string, name: string): string | null {
    return parseHeaders(block).find((h) => h.name === name)?.value ?? null;
}

export type ContentType = { type: string; params: Record<string, string> };

export function parseContentType(value: string | null): ContentType {
    if (!value) return { type: "text/plain", params: {} };
    const [type, ...rest] = value.split(";");
    const params: Record<string, string> = {};
    const re = /;\s*([^=;\s]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g;
    for (const m of (";" + rest.join(";")).matchAll(re)) {
        let v = m[2]!.trim();
        if (v.startsWith('"')) v = v.slice(1, -1).replace(/\\(.)/g, "$1");
        params[m[1]!.toLowerCase()] = v;
    }
    return { type: type!.trim().toLowerCase(), params };
}

function decodeQuotedPrintable(body: string): Uint8Array {
    const s = body.replace(/=\r?\n/g, "");
    const bytes: number[] = [];
    for (let i = 0; i < s.length; i++) {
        const ch = s[i]!;
        if (ch === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
            bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            bytes.push(s.charCodeAt(i) & 0xff);
        }
    }
    return Uint8Array.from(bytes);
}

function decodeBody(body: string, encoding: string): Uint8Array {
    if (encoding === "base64") return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
    if (encoding === "quoted-printable") return decodeQuotedPrintable(body);
    return Buffer.from(body, "latin1");
}

export function decodeCharset(bytes: Uint8Array, charset: string | undefined): string {
    const label = (charset ?? "utf-8").toLowerCase();
    try {
        const encoding = (label === "us-ascii" ? "utf-8" : label) as ConstructorParameters<typeof TextDecoder>[0];
        return new TextDecoder(encoding).decode(bytes);
    } catch {
        return Buffer.from(bytes).toString("latin1");
    }
}

function base64Lines(text: string, eol: string): string {
    return (Buffer.from(text, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join(eol) + eol;
}

function isAttachment(headers: string): boolean {
    return /^\s*attachment/i.test(header(headers, "content-disposition") ?? "");
}

function rewriteLeaf(entity: Entity, ct: ContentType, fn: TextTransform): string | null {
    const encoding = (header(entity.headers, "content-transfer-encoding") ?? "7bit").toLowerCase();
    const text = decodeCharset(decodeBody(entity.body, encoding), ct.params.charset);
    const result = fn(ct.type as TextPartType, text);
    if (result == null || result === text) return null;

    const kept = parseHeaders(entity.headers).filter(
        (h) => h.name !== "content-type" && h.name !== "content-transfer-encoding",
    );
    const params = Object.entries({ ...ct.params, charset: "utf-8" })
        .map(([k, v]) => `; ${k}="${v.replace(/["\\]/g, "\\$&")}"`)
        .join("");
    const lines = kept.map((h) => h.raw.replace(/\r?\n$/, ""));
    lines.push(`Content-Type: ${ct.type}${params}`, "Content-Transfer-Encoding: base64");
    const eol = entity.eol;
    return lines.join(eol) + eol + eol + base64Lines(result, eol);
}

function escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function transformEntity(raw: string, fn: TextTransform, depth: number): string {
    if (depth > MAX_DEPTH) return raw;
    const entity = splitEntity(raw);
    const ct = parseContentType(header(entity.headers, "content-type"));
    const encoding = (header(entity.headers, "content-transfer-encoding") ?? "7bit").toLowerCase();

    if (ct.type.startsWith("multipart/") && ct.params.boundary) {
        const body = transformMultipart(entity.body, ct.params.boundary, fn, depth);
        return body === entity.body ? raw : entity.headers + entity.separator + body;
    }
    if (ct.type === "message/rfc822" && !["base64", "quoted-printable"].includes(encoding)) {
        const inner = transformEntity(entity.body, fn, depth + 1);
        return inner === entity.body ? raw : entity.headers + entity.separator + inner;
    }
    if ((ct.type === "text/plain" || ct.type === "text/html") && !isAttachment(entity.headers)) {
        return rewriteLeaf(entity, ct, fn) ?? raw;
    }
    return raw;
}

function transformMultipart(body: string, boundary: string, fn: TextTransform, depth: number): string {
    // Une ligne de délimitation est « --boundary » ou « --boundary-- » en début de ligne.
    const re = new RegExp(`(^|\\r?\\n)--${escapeRegex(boundary)}(--)?[ \\t]*(?=\\r?\\n|$)`, "g");
    const marks = [...body.matchAll(re)];
    if (marks.length === 0) return body;

    let out = body.slice(0, marks[0]!.index);
    for (let i = 0; i < marks.length; i++) {
        const mark = marks[i]!;
        const end = mark.index + mark[0].length;
        out += mark[0];
        if (mark[2] === "--") {
            out += body.slice(end);
            return out;
        }
        const next = marks[i + 1]?.index ?? body.length;
        const segment = body.slice(end, next);
        const lead = /^\r?\n/.exec(segment)?.[0] ?? "";
        out += lead + transformEntity(segment.slice(lead.length), fn, depth + 1);
    }
    return out;
}

/** Applique `fn` à chaque partie texte ; renvoie le message (inchangé à l'octet près ailleurs). */
export function transformMessage(raw: Uint8Array, fn: TextTransform): Uint8Array {
    const source = Buffer.from(raw).toString("latin1");
    const result = transformEntity(source, fn, 0);
    return result === source ? raw : Buffer.from(result, "latin1");
}

/** Toutes les parties texte du message, messages transférés compris. */
export function collectTextParts(raw: Uint8Array): { type: TextPartType; text: string }[] {
    const parts: { type: TextPartType; text: string }[] = [];
    transformMessage(raw, (type, text) => {
        parts.push({ type, text });
        return null;
    });
    return parts;
}

/** Décode les mots encodés RFC 2047 (`=?utf-8?B?…?=`). */
export function decodeWords(value: string): string {
    return value
        .replace(/\?=\s+=\?/g, "?==?")
        .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_m, charset: string, enc: string, data: string) => {
            const bytes =
                enc.toUpperCase() === "B"
                    ? Buffer.from(data, "base64")
                    : decodeQuotedPrintable(data.replace(/_/g, " "));
            return decodeCharset(bytes, charset);
        });
}

/** Valeur décodée d'un en-tête du message principal. */
export function topHeader(raw: Uint8Array, name: string): string | null {
    const source = Buffer.from(raw.subarray(0, 256 * 1024)).toString("latin1");
    const value = header(splitEntity(source).headers, name.toLowerCase());
    return value == null ? null : decodeWords(value);
}

/** Adresse e-mail d'un en-tête From/Reply-To. */
export function addressOf(value: string | null): string | null {
    if (!value) return null;
    const angled = /<([^<>\s]+@[^<>\s]+)>/.exec(value);
    const bare = /([^\s<>"',;]+@[^\s<>"',;]+)/.exec(value);
    return (angled?.[1] ?? bare?.[1] ?? null)?.toLowerCase() ?? null;
}
