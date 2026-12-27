import type { Link } from "../../domain/entities/Link";
import type { UnavailableReason } from "../../domain/errors";

export function escapeHtml(value: unknown): string {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

const STYLE = `
:root{color-scheme:light dark;--fg:#171717;--muted:#6b6b6b;--bg:#f5efe4;--card:#fbf8f2;--line:#e4d9c6;--accent:#51696b}
@media(prefers-color-scheme:dark){:root{--fg:#f5f5f7;--muted:#a1a1a6;--bg:#111113;--card:#1c1c1f;--line:#333338;--accent:#8fb0b2}}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg);display:grid;place-items:center;min-height:100vh;padding:24px}
main{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:32px;max-width:720px;width:100%}
h1{font-size:1.4rem;margin:0 0 8px}p{color:var(--muted);margin:0 0 16px}
select,textarea{font:inherit;width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:inherit}
.report{margin:24px 0 0;font-size:13px}
input{font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:8px;width:100%;background:transparent;color:inherit}
button{font:inherit;padding:10px 16px;border:0;border-radius:8px;background:var(--accent);color:#fff;cursor:pointer;margin-top:12px}
.err{color:#d9480f}code{font:13px ui-monospace,monospace;word-break:break-all}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
.stats{display:flex;gap:24px;margin:16px 0}.stats b{display:block;font-size:1.6rem}
a{color:var(--accent)}`;

function page(title: string, body: string, head = ""): string {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>${head}<style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

export function notFoundPage(): string {
    return page("Link not found", "<h1>Link not found</h1><p>This link does not exist or has been deleted.</p>");
}

const UNAVAILABLE: Record<UnavailableReason, string> = {
    expired: "This link has expired.",
    max_clicks: "This link has reached its maximum number of clicks.",
    disabled: "This link has been disabled.",
    blocked: "This link has been blocked for security reasons.",
};

export function unavailablePage(reason: UnavailableReason): string {
    return page("Link unavailable", `<h1>Link unavailable</h1><p>${UNAVAILABLE[reason]}</p>`);
}

export function passwordPage(code: string, invalid: boolean): string {
    return page(
        "Protected link",
        `<h1>Protected link</h1><p>Enter the password to continue to the destination.</p>
<form method="post" action="/${encodeURIComponent(code)}">
<input type="password" name="password" autocomplete="current-password" required autofocus aria-label="Password">
${invalid ? '<p class="err" role="alert">Incorrect password.</p>' : ""}
<button type="submit">Continue</button></form>`,
    );
}

/** Lien discret vers la page de signalement d'abus. */
export function reportLink(code: string): string {
    return `<p class="report"><a href="/${encodeURIComponent(code)}/report">Report this link</a></p>`;
}

/** Lien à clics limités ouvert depuis un centre de données : la personne confirme. */
export function confirmPage(action: string, code: string): string {
    return page(
        "Continue to the link",
        `<h1>Continue to the link</h1><p>This link can only be opened a limited number of times. Continue to use one.</p>
<form method="post" action="${escapeHtml(action)}"><input type="hidden" name="confirm" value="1">
<button type="submit">Continue</button></form>${reportLink(code)}`,
    );
}

export function reportPage(code: string, reasons: readonly string[], sent: boolean): string {
    const body = sent
        ? "<h1>Report received</h1><p>Thank you. The owner of this service will review the link.</p>"
        : `<h1>Report this link</h1><p>Tell us what is wrong with <code>/${escapeHtml(code)}</code>.</p>
<form method="post" action="/${encodeURIComponent(code)}/report">
<p><label for="reason">Reason</label><br><select id="reason" name="reason">${reasons.map((r) => `<option value="${r}">${r[0]!.toUpperCase()}${r.slice(1)}</option>`).join("")}</select></p>
<p><label for="details">Details (optional)</label><br><textarea id="details" name="details" rows="4" maxlength="1000"></textarea></p>
<button type="submit">Send report</button></form>`;
    return page("Report a link", body);
}

/** Carte d'aperçu pour les robots des réseaux sociaux (Open Graph / Twitter). */
export function previewPage(link: Link, shortUrl: string, destination: string | null): string {
    const title = link.title ?? destination ?? "Shared link";
    const meta = [
        ["og:type", "website"],
        ["og:url", shortUrl],
        ["og:title", title],
        ["og:description", link.description],
        ["og:image", link.imageUrl],
        ["twitter:card", link.imageUrl ? "summary_large_image" : "summary"],
        ["twitter:title", title],
        ["twitter:description", link.description],
        ["twitter:image", link.imageUrl],
    ]
        .filter(([, v]) => v)
        .map(([k, v]) => `<meta property="${k}" content="${escapeHtml(v)}">`)
        .join("");
    return page(
        title,
        `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(link.description ?? "")}</p>
${destination ? `<p><a href="${escapeHtml(destination)}">${escapeHtml(destination)}</a></p>` : ""}${reportLink(link.code)}`,
        meta + `<meta name="description" content="${escapeHtml(link.description ?? "")}">`,
    );
}

type ReportForPage = {
    link: { code: string; createdAt: Date };
    totals: { clicks: number; humanClicks: number; anchoredClicks: number };
    registry: { chainId: number; contractAddress: string } | null;
    anchors: {
        id: string;
        merkleRoot: string;
        leafCount: number;
        status: string;
        txHash: string | null;
        explorerUrl: string | null;
        anchoredAt: Date | null;
    }[];
};

const CHAINS: Record<number, string> = {
    1: "Ethereum",
    10: "Optimism",
    137: "Polygon",
    8453: "Base",
    42161: "Arbitrum",
    84532: "Base Sepolia",
    11155111: "Sepolia",
    31337: "local network",
};

const VERIFY_STYLE = `
:root{--fg:#171717;--muted:#6b6b6b;--bg:#f5efe4;--card:#fbf8f2;--line:#e4d9c6;--soft:#ece3d4;--accent:#51696b;--ink:#2f4748;--tint:#e3eceb}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:#3f5557}a:hover{color:var(--fg)}code,.mono{font-family:"IBM Plex Mono",ui-monospace,monospace}
.serif{font-family:Fraunces,Georgia,serif;font-weight:400}
header{display:flex;align-items:center;gap:16px;height:80px;padding:0 40px;border-bottom:1px solid var(--line)}
.brand{font-size:26px;letter-spacing:-.01em}.sep{width:1px;height:24px;background:var(--line)}.crumb{font-size:14px;font-weight:500;color:var(--muted)}
main{max-width:1040px;margin:0 auto;padding:56px 32px 64px;display:flex;flex-direction:column;gap:36px}
.pill{align-self:flex-start;display:flex;align-items:center;gap:8px;height:32px;padding:0 14px;border-radius:6px;background:var(--tint);color:var(--ink);font-size:13px;font-weight:600}
.pill.off{background:var(--soft);color:var(--muted)}
h1{margin:0;font-size:clamp(32px,6vw,50px);line-height:1.1;word-break:break-all}
.lead{margin:0;font-size:18px;line-height:1.6;max-width:720px;color:var(--muted)}
.stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:6px}
.stat{padding:22px;display:flex;flex-direction:column;gap:4px}.stat b{font-size:40px;line-height:1.1;font-weight:600;letter-spacing:-.02em}.stat span{font-size:14px;color:var(--muted)}
h2{margin:0}.h2{font-size:30px}
.scroll{overflow-x:auto}table{border-collapse:separate;border-spacing:0;width:100%;min-width:720px}
th{font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);text-align:left;padding:12px 16px;border-bottom:1px solid var(--line)}
td{font-size:14px;padding:0 16px;height:56px;border-bottom:1px solid var(--soft)}tbody tr:last-child td{border-bottom:0}
td code{font-size:13px}.ok{display:inline-flex;align-items:center;gap:6px;color:var(--ink);font-weight:600}.wait{color:var(--muted);font-weight:500}
.empty{padding:20px;color:var(--muted);margin:0}
.row{display:flex;gap:16px;flex-wrap:wrap}.box{padding:24px;display:flex;flex-direction:column;gap:12px}
.box p{margin:0;font-size:15px;line-height:1.6;color:var(--muted)}.box code{font-size:13px;color:var(--fg)}
.btn{align-self:flex-start;display:flex;align-items:center;gap:8px;height:48px;padding:0 20px;border-radius:6px;background:var(--accent);color:#fff;font-size:15px;font-weight:600;text-decoration:none}.btn:hover{background:#415658;color:#fff}
.label{font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.addr{display:flex;align-items:center;min-height:40px;padding:8px 12px;background:var(--soft);border-radius:8px;font-size:13px;word-break:break-all}
footer{padding:0 32px 40px;text-align:center;font-size:13px;color:var(--muted)}
@media(max-width:720px){header{padding:0 20px}main{padding:32px 20px 48px}.stats{grid-template-columns:1fr}}
@media(prefers-reduced-motion:reduce){*{animation:none!important}}`;

const CHECK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const ANCHOR = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M12 7.5V21M5 12.5a7 7.5 0 0 0 14 0M3 12.5h4M17 12.5h4"/></svg>`;
const DOWNLOAD = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>`;

const short = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;
const when = (d: Date | null) =>
    d ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(d)) + " UTC" : "—";
const count = (n: number) => new Intl.NumberFormat("en").format(n);

/** Page publique de vérification (design « Public verification » de Claude Design). */
export function verifyPage(report: ReportForPage, shortHost = ""): string {
    const code = encodeURIComponent(report.link.code);
    const chain = report.registry ? (CHAINS[report.registry.chainId] ?? `chain ${report.registry.chainId}`) : null;
    const pending = Math.max(0, report.totals.clicks - report.totals.anchoredClicks);
    const rows = report.anchors
        .map((a) => {
            const confirmed = a.status === "CONFIRMED";
            const tx = a.explorerUrl
                ? `<a href="${escapeHtml(a.explorerUrl)}" rel="noopener" class="mono">${escapeHtml(short(a.txHash!))} ↗</a>`
                : a.txHash
                  ? `<code>${escapeHtml(short(a.txHash))}</code>`
                  : "—";
            return `<tr><td><code title="${escapeHtml(a.merkleRoot)}">${escapeHtml(short(a.merkleRoot))}</code></td><td>${count(a.leafCount)}</td>
<td>${confirmed ? `<span class="ok">${CHECK} Confirmed</span>` : `<span class="wait">${escapeHtml(a.status.toLowerCase())}</span>`}</td>
<td>${tx}</td><td style="color:var(--muted)">${escapeHtml(when(a.anchoredAt))}</td></tr>`;
        })
        .join("");
    const next = pending ? `<tr><td><code>—</code></td><td>${count(pending)}</td><td><span class="wait">Next batch</span></td><td>—</td><td style="color:var(--muted)">—</td></tr>` : "";
    const title = `${shortHost}/${report.link.code}`;
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Klio · Public verification · ${escapeHtml(report.link.code)}</title><style>${VERIFY_STYLE}</style></head><body>
<header><span class="brand serif">Klio</span><span class="sep"></span><span class="crumb">Public verification</span></header>
<main>
<div style="display:flex;flex-direction:column;gap:16px">
${chain ? `<span class="pill">${ANCHOR} Anchored on ${escapeHtml(chain)}</span>` : `<span class="pill off">${ANCHOR} Timestamped by Klio (no blockchain configured)</span>`}
<h1><span class="mono">${escapeHtml(title)}</span></h1>
<p class="lead">Every click is hashed, grouped into a Merkle tree, and its root is published${chain ? " on the blockchain" : ""}. Anyone can verify these numbers without trusting Klio.</p>
</div>
<section class="stats">
<div class="card stat"><b>${count(report.totals.humanClicks)}</b><span>Clicks counted</span></div>
<div class="card stat"><b>${count(report.totals.clicks)}</b><span>Clicks traced, bots included</span></div>
<div class="card stat"><b>${count(report.totals.anchoredClicks)}</b><span>Clicks anchored</span></div>
</section>
<section style="display:flex;flex-direction:column;gap:14px">
<h2 class="serif h2">Anchored batches</h2>
<div class="card" style="overflow:hidden">${
        rows || next
            ? `<div class="scroll"><table><thead><tr><th scope="col">Merkle root</th><th scope="col">Clicks</th><th scope="col">Status</th><th scope="col">Transaction</th><th scope="col">Anchored</th></tr></thead><tbody>${rows}${next}</tbody></table></div>`
            : `<p class="empty">No clicks yet. Batches are anchored every hour.</p>`
    }</div>
</section>
<section class="row">
<div class="card box" style="flex:1 1 420px"><h2 style="font-size:18px;font-weight:600">Verify it yourself</h2>
<p>Download the proofs, then call <code>verifyLeaf(root, leaf, proof)</code> on the contract, or send them to <code>POST /verify</code>.</p>
<a class="btn" href="/verify/${code}/report.json" download>${DOWNLOAD} Download proofs (JSON)</a></div>
<div class="card box" style="flex:1 1 300px;font-size:14px;gap:10px"><span class="label">Registry</span><a href="/${code}/report">Report this link</a>${
        report.registry
            ? `<span>Network: ${escapeHtml(chain)}</span><span class="addr mono">${escapeHtml(report.registry.contractAddress)}</span><span style="color:var(--muted);line-height:1.5">Only the Klio server can anchor; anyone can verify.</span>`
            : `<span style="color:var(--muted);line-height:1.5">On-chain anchoring is not configured. Merkle roots are computed and timestamped in Klio's database only.</span>`
    }</div>
</section>
</main>
<footer>Klio · verifiable link statistics</footer>
</body></html>`;
}

// --- Sécurité (pages minimales, à remplacer par le front Svelte) ---------------------

export function warningPage(url: string, reasons: string[], continueUrl: string, footer = ""): string {
    const items = reasons.slice(0, 6).map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    return page(
        "Warning: suspicious link",
        `<h1>Warning: this link looks suspicious</h1>
<p>You are about to be sent to:</p><p><code>${escapeHtml(url)}</code></p>
${items ? `<ul>${items}</ul>` : ""}
<p>Do not enter any password or payment details unless you are sure about this site.</p>
<p><a href="${escapeHtml(continueUrl)}" rel="noreferrer">Continue anyway</a></p>${footer}`,
    );
}

export function blockedPage(reasons: string[], footer = ""): string {
    const items = reasons.slice(0, 6).map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    return page(
        "Link blocked",
        `<h1>Link blocked</h1><p>This link leads to a site considered dangerous (phishing or malware).</p>
${items ? `<ul>${items}</ul>` : ""}<p>If you think this is a mistake, contact your security team.</p>${footer}`,
    );
}

export function trainingPage(campaignName: string): string {
    return page(
        "Phishing awareness exercise",
        `<h1>This was a phishing exercise</h1>
<p>This message was part of the “${escapeHtml(campaignName)}” exercise. No data was collected on this page.</p>
<p>What to check before clicking:</p>
<ul><li>the sender's real address, not just the display name;</li>
<li>the link's real address (hover over it before clicking);</li>
<li>unusual urgency, threats or rewards;</li>
<li>requests for passwords, payments or attachments to open.</li></ul>
<p>When in doubt, forward the message to your security team instead of clicking.</p>`,
    );
}
