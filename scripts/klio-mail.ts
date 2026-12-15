#!/usr/bin/env bun
/**
 * Intégration Postfix de Klio. Lit un message brut sur l'entrée standard.
 *
 *   klio-mail.ts filter -f <expéditeur> -- <destinataires…>
 *       Filtre de contenu (FILTER_README, « simple content filter ») : réécrit les liens
 *       vers Klio puis réinjecte le message avec sendmail.
 *
 *   klio-mail.ts check
 *       Boîte « verif@ » (alias pipe) : transmet le message au vérificateur, qui répond
 *       à l'expéditeur.
 *
 * Variables : KLIO_URL (ex. http://127.0.0.1:3000), KLIO_API_KEY (clé d'API de workspace `klio_…` ou ADMIN_API_KEY),
 * KLIO_SENDMAIL (défaut /usr/sbin/sendmail), KLIO_ON_ERROR = deliver | tempfail
 * (défaut deliver : en cas de panne de Klio, le message part sans réécriture).
 */

const EX_TEMPFAIL = 75;
const EX_USAGE = 64;

const base = (process.env.KLIO_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const apiKey = process.env.KLIO_API_KEY;
const sendmail = process.env.KLIO_SENDMAIL ?? "/usr/sbin/sendmail";
const onError = process.env.KLIO_ON_ERROR === "tempfail" ? "tempfail" : "deliver";

function headers(): Record<string, string> {
    return {
        "content-type": "message/rfc822",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    };
}

async function readStdin(): Promise<Uint8Array> {
    return new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
}

async function reinject(message: Uint8Array, sender: string, recipients: string[]): Promise<number> {
    const proc = Bun.spawn([sendmail, "-G", "-i", "-f", sender, "--", ...recipients], {
        stdin: "pipe",
        stdout: "inherit",
        stderr: "inherit",
    });
    proc.stdin.write(message);
    await proc.stdin.end();
    return proc.exited;
}

async function filter(args: string[]): Promise<number> {
    const f = args.indexOf("-f");
    const sep = args.indexOf("--");
    if (f < 0 || sep < 0 || sep === args.length - 1) {
        console.error("usage: klio-mail.ts filter -f <sender> -- <recipient…>");
        return EX_USAGE;
    }
    const sender = args[f + 1] ?? "";
    const recipients = args.slice(sep + 1);
    const original = await readStdin();

    let message = original;
    try {
        const res = await fetch(`${base}/api/mail/rewrite`, {
            method: "POST",
            headers: headers(),
            body: original,
            signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`Klio responded ${res.status}`);
        message = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
        console.error(`klio-mail: rewrite failed: ${err instanceof Error ? err.message : err}`);
        if (onError === "tempfail") return EX_TEMPFAIL;
    }
    const code = await reinject(message, sender, recipients);
    return code === 0 ? 0 : EX_TEMPFAIL;
}

async function check(): Promise<number> {
    const message = await readStdin();
    try {
        const res = await fetch(`${base}/api/mail/check`, {
            method: "POST",
            headers: headers(),
            body: message,
            signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`Klio responded ${res.status}`);
        return 0;
    } catch (err) {
        console.error(`klio-mail: check failed: ${err instanceof Error ? err.message : err}`);
        // Postfix réessaiera plus tard.
        return EX_TEMPFAIL;
    }
}

const [mode, ...rest] = process.argv.slice(2);
const code = mode === "filter" ? await filter(rest) : mode === "check" ? await check() : EX_USAGE;
if (code === EX_USAGE && mode !== "filter") console.error("usage: klio-mail.ts filter|check");
process.exit(code);
