import { createHmac } from "node:crypto";
import type { WebhookPayload } from "../../domain/entities/WebhookDelivery";
import type { IWebhookTransport, SignedPayload } from "../../domain/services";

/** Un secret `whsec_<base64>` est décodé ; sinon il est utilisé tel quel (UTF-8). */
function secretBytes(secret: string): Buffer {
    return secret.startsWith("whsec_")
        ? Buffer.from(secret.slice("whsec_".length), "base64")
        : Buffer.from(secret, "utf8");
}

/**
 * Signature au format Standard Webhooks (https://www.standardwebhooks.com) :
 * base64(HMAC-SHA256(secret, "<id>.<timestamp>.<body>")). Le timestamp est signé,
 * le destinataire peut donc refuser un message rejoué.
 */
export function signWebhook(secret: string, id: string, timestamp: number, body: string): string {
    const mac = createHmac("sha256", secretBytes(secret)).update(`${id}.${timestamp}.${body}`).digest("base64");
    return `v1,${mac}`;
}

export class FetchWebhookTransport implements IWebhookTransport {
    constructor(private readonly timeoutMs = 10_000) {}

    async send(input: { url: string; secret: string; payload: WebhookPayload | SignedPayload }): Promise<{ statusCode: number }> {
        const body = JSON.stringify(input.payload);
        const timestamp = Math.floor(Date.now() / 1000);
        const res = await fetch(input.url, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "user-agent": "Klio-Webhooks/1.0",
                "webhook-id": input.payload.id,
                "webhook-timestamp": String(timestamp),
                "webhook-signature": signWebhook(input.secret, input.payload.id, timestamp, body),
            },
            body,
            // Pas de redirection suivie : elle pourrait contourner la protection SSRF.
            redirect: "manual",
            signal: AbortSignal.timeout(this.timeoutMs),
        });
        await res.body?.cancel();
        return { statusCode: res.status };
    }
}
