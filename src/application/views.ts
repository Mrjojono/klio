import type { ClickEvent } from "../domain/entities/ClickEvent";
import type { Link } from "../domain/entities/Link";

/** Représentation publique d'un clic (webhooks, temps réel, API). */
export function clickView(click: ClickEvent) {
    return {
        id: click.id,
        linkId: click.linkId,
        clickedAt: click.clickedAt.toISOString(),
        ip: click.ip,
        ipHash: click.ipHash,
        country: click.country,
        countryCode: click.countryCode,
        city: click.city,
        userAgent: click.userAgent,
        browser: click.browser,
        os: click.os,
        device: click.device,
        referer: click.referer,
        refererHost: click.refererHost,
        isBot: click.isBot,
        destinationUrl: click.destinationUrl,
        variant: click.variant,
        anchored: click.anchorId != null,
    };
}
export type ClickView = ReturnType<typeof clickView>;

export function linkRef(link: Link) {
    return { id: link.id, code: link.code, targetUrl: link.targetUrl };
}
