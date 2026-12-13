import type { Conversion } from "../../domain/entities/Conversion";
import type { Link } from "../../domain/entities/Link";
import type { WebhookDelivery } from "../../domain/entities/WebhookDelivery";

export function presentLink(link: Link, baseUrl: string, extra: { webhookSecret?: string | null } = {}) {
    return {
        id: link.id,
        code: link.code,
        shortUrl: `${baseUrl.replace(/\/$/, "")}/${link.code}`,
        targetUrl: link.targetUrl,
        title: link.title,
        description: link.description,
        imageUrl: link.imageUrl,
        tags: link.tags,
        hasPassword: link.passwordHash != null,
        routing: link.routing,
        trackConversions: link.trackConversions,
        publicStats: link.publicStats,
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
