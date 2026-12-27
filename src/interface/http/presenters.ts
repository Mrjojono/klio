import type { ApiKey, Invitation, MemberView, User, WorkspaceWithRole } from "../../domain/entities/Account";
import type { Conversion } from "../../domain/entities/Conversion";
import type { Link } from "../../domain/entities/Link";
import type { WebhookDelivery } from "../../domain/entities/WebhookDelivery";

/** URL courte : domaine personnalisé du lien (même schéma que l'hôte principal), sinon l'hôte principal. */
export function shortUrlOf(link: Pick<Link, "code" | "domainHost">, baseUrl: string): string {
    const base = baseUrl.replace(/\/$/, "");
    return link.domainHost ? `${new URL(base).protocol}//${link.domainHost}/${link.code}` : `${base}/${link.code}`;
}

export function presentLink(link: Link, baseUrl: string, extra: { webhookSecret?: string | null } = {}) {
    return {
        id: link.id,
        code: link.code,
        shortUrl: shortUrlOf(link, baseUrl),
        domain: link.domainHost,
        folderId: link.folderId,
        qrPlaceId: link.qrPlaceId,
        /** Toujours sur l'hôte principal : le QR encode l'URL courte, domaine compris. */
        qrUrl: `${baseUrl.replace(/\/$/, "")}/${link.code}/qr`,
        targetUrl: link.targetUrl,
        title: link.title,
        description: link.description,
        imageUrl: link.imageUrl,
        tags: link.tags,
        hasPassword: link.passwordHash != null,
        routing: link.routing,
        trackConversions: link.trackConversions,
        publicStats: link.publicStats,
        securityMode: link.securityMode,
        expiresAt: link.expiresAt,
        maxClicks: link.maxClicks,
        clickCount: link.clickCount,
        clicksRemaining: link.clicksRemaining,
        status: link.status,
        security: {
            riskScore: link.riskScore,
            lastScanAt: link.lastScanAt,
            blockedReason: link.blockedReason,
            blockedAt: link.blockedAt,
        },
        webhookUrl: link.webhookUrl,
        webhookConfigured: link.hasWebhook,
        // Le secret n'est renvoyé qu'au moment où il est créé.
        ...(extra.webhookSecret ? { webhookSecret: extra.webhookSecret } : {}),
        createdAt: link.createdAt,
        updatedAt: link.updatedAt,
    };
}

export function presentDelivery(d: WebhookDelivery) {
    return {
        id: d.id,
        event: d.event,
        endpointId: d.endpointId,
        clickId: d.clickId,
        status: d.status,
        attempts: d.attempts,
        lastStatusCode: d.lastStatusCode,
        lastError: d.lastError,
        deliveredAt: d.deliveredAt,
        createdAt: d.createdAt,
        payload: d.payload,
    };
}

export function presentConversion(c: Conversion) {
    return { ...c };
}

export function presentScan(scan: import("../../domain/entities/Security").UrlScan) {
    return {
        id: scan.id,
        url: scan.url,
        finalUrl: scan.finalUrl,
        verdict: scan.verdict,
        score: scan.score,
        signals: scan.signals,
        chain: scan.chain,
        incomplete: scan.incomplete,
        trigger: scan.trigger,
        durationMs: scan.durationMs,
        screenshotUrl: scan.hasScreenshot ? `/api/scans/${scan.id}/screenshot` : null,
        createdAt: scan.createdAt,
    };
}

export function presentUser(u: User) {
    return { id: u.id, email: u.email, name: u.name, superAdmin: u.superAdmin };
}

export function presentWorkspace(w: WorkspaceWithRole) {
    return { id: w.id, name: w.name, slug: w.slug, createdAt: w.createdAt, role: w.role };
}

export function presentMember(m: MemberView) {
    return { userId: m.userId, email: m.email, name: m.name, role: m.role, createdAt: m.createdAt };
}

/** Le jeton n'est présent qu'à la création et au renvoi. */
export function presentInvitation(i: Invitation, sent?: { token: string; emailed: boolean }) {
    return { id: i.id, email: i.email, role: i.role, createdAt: i.createdAt, expiresAt: i.expiresAt, ...(sent ? { token: sent.token, emailed: sent.emailed } : {}) };
}

/** Jamais l'empreinte ; la clé complète seulement à la création. */
export function presentApiKey(k: ApiKey, key?: string) {
    return {
        id: k.id,
        name: k.name,
        prefix: k.prefix,
        role: k.role,
        createdAt: k.createdAt,
        lastUsedAt: k.lastUsedAt,
        expiresAt: k.expiresAt,
        revokedAt: k.revokedAt,
        ...(key ? { key } : {}),
    };
}
