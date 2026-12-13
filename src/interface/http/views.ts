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
:root{color-scheme:light dark;--fg:#1d1d1f;--muted:#6e6e73;--bg:#f5f5f7;--card:#fff;--line:#d2d2d7;--accent:#3b5bdb}
@media(prefers-color-scheme:dark){:root{--fg:#f5f5f7;--muted:#a1a1a6;--bg:#111113;--card:#1c1c1f;--line:#333338;--accent:#7b93ff}}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg);display:grid;place-items:center;min-height:100vh;padding:24px}
main{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:32px;max-width:720px;width:100%}
h1{font-size:1.4rem;margin:0 0 8px}p{color:var(--muted);margin:0 0 16px}
input{font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:8px;width:100%;background:transparent;color:inherit}
button{font:inherit;padding:10px 16px;border:0;border-radius:8px;background:var(--accent);color:#fff;cursor:pointer;margin-top:12px}
.err{color:#d9480f}code{font:13px ui-monospace,monospace;word-break:break-all}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
.stats{display:flex;gap:24px;margin:16px 0}.stats b{display:block;font-size:1.6rem}
a{color:var(--accent)}`;

function page(title: string, body: string, head = ""): string {
    return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>${head}<style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

export function notFoundPage(): string {
    return page("Lien introuvable", "<h1>Lien introuvable</h1><p>Ce lien n'existe pas ou a été supprimé.</p>");
}

const UNAVAILABLE: Record<UnavailableReason, string> = {
    expired: "Ce lien a expiré.",
    max_clicks: "Ce lien a atteint son nombre maximal de clics.",
    disabled: "Ce lien a été désactivé.",
    blocked: "Ce lien a été bloqué pour raison de sécurité.",
};

export function unavailablePage(reason: UnavailableReason): string {
    return page("Lien indisponible", `<h1>Lien indisponible</h1><p>${UNAVAILABLE[reason]}</p>`);
}

export function passwordPage(code: string, invalid: boolean): string {
    return page(
        "Lien protégé",
        `<h1>Lien protégé</h1><p>Entrez le mot de passe pour continuer.</p>
<form method="post" action="/${encodeURIComponent(code)}">
<input type="password" name="password" autocomplete="current-password" required autofocus aria-label="Mot de passe">
${invalid ? '<p class="err" role="alert">Mot de passe incorrect.</p>' : ""}
<button type="submit">Continuer</button></form>`,
    );
}

/** Carte d'aperçu pour les robots des réseaux sociaux (Open Graph / Twitter). */
export function previewPage(link: Link, shortUrl: string): string {
    const title = link.title ?? link.targetUrl;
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
<p><a href="${escapeHtml(link.targetUrl)}">${escapeHtml(link.targetUrl)}</a></p>`,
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

export function verifyPage(report: ReportForPage): string {
    const code = encodeURIComponent(report.link.code);
    const rows = report.anchors
        .map(
            (a) => `<tr><td><code>${escapeHtml(a.merkleRoot.slice(0, 18))}…</code></td><td>${a.leafCount}</td>
<td>${escapeHtml(a.status)}</td><td>${
                a.explorerUrl
                    ? `<a href="${escapeHtml(a.explorerUrl)}" rel="noopener">${escapeHtml(a.txHash!.slice(0, 14))}…</a>`
                    : a.txHash
                      ? `<code>${escapeHtml(a.txHash.slice(0, 14))}…</code>`
                      : "—"
            }</td><td>${a.anchoredAt ? escapeHtml(new Date(a.anchoredAt).toISOString()) : "—"}</td></tr>`,
        )
        .join("");
    return page(
        `Statistiques vérifiables · ${report.link.code}`,
        `<h1>Statistiques vérifiables · /${escapeHtml(report.link.code)}</h1>
<p>Chaque clic est condensé en empreinte, regroupé dans un arbre de Merkle dont la racine est publiée sur une blockchain.
N'importe qui peut télécharger les preuves et les vérifier sans faire confiance à Klio.</p>
<div class="stats"><div><b>${report.totals.humanClicks}</b>clics comptés</div>
<div><b>${report.totals.clicks}</b>clics tracés (robots compris)</div>
<div><b>${report.totals.anchoredClicks}</b>clics ancrés</div></div>
${report.registry ? `<p>Registre : chaîne ${report.registry.chainId}, contrat <code>${escapeHtml(report.registry.contractAddress)}</code></p>` : "<p>Ancrage on-chain non configuré : racines calculées et horodatées en base uniquement.</p>"}
${rows ? `<table><thead><tr><th>Racine</th><th>Clics</th><th>Statut</th><th>Transaction</th><th>Ancré le</th></tr></thead><tbody>${rows}</tbody></table>` : "<p>Aucun clic ancré pour l'instant (lots horaires).</p>"}
<p style="margin-top:16px"><a href="/verify/${code}/report.json">Télécharger les preuves (JSON)</a></p>`,
    );
}

// --- Sécurité (pages minimales, à remplacer par le front Svelte) ---------------------

export function warningPage(url: string, reasons: string[], continueUrl: string): string {
    const items = reasons.slice(0, 6).map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    return page(
        "Attention : lien suspect",
        `<h1>Attention : ce lien semble suspect</h1>
<p>Vous allez être redirigé vers :</p><p><code>${escapeHtml(url)}</code></p>
${items ? `<ul>${items}</ul>` : ""}
<p>Ne saisissez aucun identifiant ni information de paiement si vous n'êtes pas certain du site.</p>
<p><a href="${escapeHtml(continueUrl)}" rel="noreferrer">Continuer quand même</a></p>`,
    );
}

export function blockedPage(reasons: string[]): string {
    const items = reasons.slice(0, 6).map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    return page(
        "Lien bloqué",
        `<h1>Lien bloqué</h1><p>Ce lien mène vers un site jugé dangereux (phishing ou logiciel malveillant).</p>
${items ? `<ul>${items}</ul>` : ""}<p>Si vous pensez qu'il s'agit d'une erreur, contactez l'équipe sécurité.</p>`,
    );
}

export function trainingPage(campaignName: string): string {
    return page(
        "Exercice de sensibilisation",
        `<h1>Ceci était un exercice de phishing</h1>
<p>Ce message faisait partie de l'exercice « ${escapeHtml(campaignName)} ». Aucune donnée n'a été collectée sur cette page.</p>
<p>Les indices à vérifier avant de cliquer :</p>
<ul><li>l'adresse réelle de l'expéditeur, pas seulement son nom affiché ;</li>
<li>l'adresse du lien (survolez-le avant de cliquer) ;</li>
<li>l'urgence, la menace ou la récompense inhabituelle ;</li>
<li>une demande d'identifiants, de paiement ou de pièce jointe à ouvrir.</li></ul>
<p>En cas de doute, transférez le message à l'équipe sécurité au lieu de cliquer.</p>`,
    );
}
