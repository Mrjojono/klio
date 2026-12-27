import { randomUUID } from "node:crypto";
import type { NewClickEvent } from "../../domain/entities/ClickEvent";
import { LinkStatus, type Link } from "../../domain/entities/Link";
import type { UrlScan } from "../../domain/entities/Security";
import { LinkUnavailableError, NotFoundError, UrlBlockedError, type UnavailableReason } from "../../domain/errors";
import type { GeoData, IClickRepository, ILinkRepository } from "../../domain/repositories";
import { resolveDestination } from "../../domain/routing";
import type {
    IGeoLocator,
    IIpPrivacy,
    IJobQueue,
    IPasswordHasher,
    IUserAgentParser,
    Logger,
} from "../../domain/services";
import { hostOf, withParams } from "../../shared/url";
import type { LinkLifecycle } from "../links/LinkLifecycle";
import { reasonsOf, type ClickProtection } from "../security/ClickProtection";
import type { SecurityPolicies } from "../security/SecurityPolicies";
import type { SecurityPolicy } from "../../domain/security/policy";
import type { EffectivePolicy } from "../security/SecurityPolicies";

export type RedirectInput = {
    code: string;
    ip: string;
    userAgent: string;
    referer: string | null;
    /** Paramètres de la requête, transmis à la destination. */
    query: Record<string, string>;
    /** Mot de passe soumis par le formulaire, pour les liens protégés. */
    password?: string;
    /** Jeton d'acquittement d'un avertissement de sécurité. */
    ack?: string;
    /** Le visiteur a validé la page « Continuer » (lien à clics limités, ouvert depuis un centre de données). */
    confirmed?: boolean;
    /** Domaine personnalisé par lequel la requête arrive (ADR-008) ; absent : hôte principal. */
    viaDomain?: string | null;
    /** Première langue de l'en-tête Accept-Language, déjà validée. */
    language?: string | null;
    /** Pays donné par le CDN devant Klio (CF-IPCountry…), seulement derrière un proxy de confiance. */
    edgeCountryCode?: string | null;
};

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

function edgeGeo(code: string | null | undefined): GeoData | null {
    if (!code || !/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return null;
    let country: string | null = null;
    try {
        country = REGION_NAMES.of(code) ?? null;
    } catch {
        return null;
    }
    // Le CDN ne donne que le pays : ni ville ni position.
    return { country, countryCode: code, city: null, latitude: null, longitude: null };
}

export type RedirectOutcome =
    | { kind: "redirect"; url: string; clickId: string }
    | { kind: "password"; link: Link; invalid: boolean }
    | { kind: "preview"; link: Link; url: string | null }
    | { kind: "confirm"; link: Link }
    /** Destination à risque : page d'avertissement, le visiteur peut continuer avec `ack`. */
    | { kind: "warning"; link: Link; url: string; scan: UrlScan; ack: string };

/** Paramètre ajouté à la destination quand le suivi des conversions est actif. */
export const CLICK_ID_PARAM = "klio_id";

function utm(value: string | undefined): string | null {
    const v = value?.trim();
    return v ? v.slice(0, 200) : null;
}

/** Politique avec règles de détection : fournie par le service des politiques. */
const isEffective = (p: SecurityPolicy | EffectivePolicy): p is EffectivePolicy => "rules" in p;

export class ResolveRedirectUseCase {
    constructor(
        private readonly links: ILinkRepository,
        private readonly clicks: IClickRepository,
        private readonly jobs: IJobQueue,
        private readonly geo: IGeoLocator,
        private readonly userAgents: IUserAgentParser,
        private readonly ipPrivacy: IIpPrivacy,
        private readonly passwords: IPasswordHasher,
        private readonly lifecycle: LinkLifecycle,
        private readonly logger: Logger,
        private readonly protection: ClickProtection | null = null,
        private readonly policies: SecurityPolicies | null = null,
    ) {}

    async execute(input: RedirectInput, now = new Date()): Promise<RedirectOutcome> {
        const link = await this.links.findByCode(input.code);
        if (!link) throw new NotFoundError("Link");
        // Sur un domaine personnalisé, seuls ses liens répondent : jamais ceux d'un autre client.
        if (input.viaDomain && link.domainHost !== input.viaDomain) throw new NotFoundError("Link");

        const reason = link.unavailableReason(now);
        if (reason) await this.unavailable(link, reason);

        if (link.passwordHash) {
            if (input.password === undefined) return { kind: "password", link, invalid: false };
            if (!(await this.passwords.verify(input.password, link.passwordHash))) {
                return { kind: "password", link, invalid: true };
            }
        }

        const parsed = this.userAgents.parse(input.userAgent);
        const located = this.geo.lookupSync(input.ip);
        const edge = edgeGeo(input.edgeCountryCode);
        const geo: GeoData | null = located?.countryCode ? located : edge ? { ...located, ...edge } : located;
        // Un clic depuis un centre de données vient d'un scanner (Safe Links, Proofpoint…) : traité comme robot.
        const ua = geo?.network === "hosting" ? { ...parsed, isBot: true } : parsed;

        const destination = resolveDestination(link.targetUrl, link.routing, {
            countryCode: geo?.countryCode ?? null,
            device: ua.device,
            os: ua.osKey,
        });

        // La destination est vérifiée pour tout le monde, robots compris : un visiteur peut se
        // faire passer pour un robot, ou passer par un VPN classé « centre de données ».
        let bypassed: UrlScan | null = null;
        const policy = !this.protection ? null : await this.policyFor(link);
        if (this.protection && policy && policy.mode !== "OFF") {
            const raw = await this.protection.assess(destination.url, "click", true);
            const scan = raw && this.policies && isEffective(policy) ? this.policies.adjust(raw, policy) : raw;
            const ctx = {
                source: "link" as const,
                linkId: link.id,
                workspaceId: link.workspaceId,
                ipHash: this.ipPrivacy.hash(input.ip),
                userAgent: input.userAgent,
            };
            if (policy.mode === "MONITOR") {
                // Journal seulement : le visiteur passe, l'équipe voit ce qui aurait été arrêté.
                if (!ua.isBot && scan && scan.verdict !== "ALLOW") await this.protection.record(ctx, destination.url, "MONITORED", scan);
            } else if (scan?.verdict === "BLOCK") {
                await this.protection.record(ctx, destination.url, "BLOCKED", scan);
                await this.lifecycle
                    .block(link, "dangerous_destination", { url: destination.url, score: scan.score, scanId: scan.id }, now)
                    .catch((err) => this.logger.error({ err, linkId: link.id }, "link block failed"));
                throw new UrlBlockedError(destination.url, scan.score, reasonsOf(scan));
            } else if (scan?.verdict === "WARN") {
                const scope = `link:${link.code}`;
                if (!this.protection.verifyAck(scope, input.ack, now)) {
                    if (!ua.isBot) await this.protection.record(ctx, destination.url, "WARNED", scan);
                    return { kind: "warning", link, url: destination.url, scan, ack: this.protection.ackToken(scope, now) };
                }
                bypassed = scan;
                await this.protection.record(ctx, destination.url, "BYPASSED", scan);
            }
        }

        const limited = link.maxClicks != null;
        // Les robots déclarés (Slack, WhatsApp, curl…) reçoivent une carte et ne consomment pas de
        // clic. Pour un lien à clics limités, la carte ne donne jamais la destination.
        if (parsed.isBot && (link.hasPreview || limited)) {
            const clickId = randomUUID();
            await this.clicks.create(this.buildClick(clickId, link, input, ua, geo, null, "preview", now));
            await this.enqueueProcessing(clickId, input.ip);
            return { kind: "preview", link, url: limited ? null : link.targetUrl };
        }
        // Depuis un centre de données avec un navigateur ordinaire : scanner de messagerie ou
        // personne derrière un VPN. Seule la seconde valide la page ; son clic est alors compté.
        const confirmed = input.confirmed === true || input.password !== undefined;
        if (limited && ua.isBot && !confirmed) return { kind: "confirm", link };
        // Un clic validé par une personne compte dans la limite, quel que soit son réseau.
        const counted = !ua.isBot || (limited && confirmed);

        const clickId = randomUUID();
        const click = this.buildClick(clickId, link, input, ua, geo, destination.url, destination.variant, now);
        if (bypassed) this.logger.info({ clickId, scanId: bypassed.id }, "risky destination opened after warning");

        if (!counted) {
            // Tracé, mais hors compteur : un robot ne doit pas épuiser maxClicks.
            await this.clicks.create(click);
        } else {
            const result = await this.clicks.recordCounted(click, now);
            if (!result.accepted) {
                // Course perdue (dernier clic autorisé pris par une autre requête, expiration…).
                const fresh = (await this.links.findById(link.id)) ?? link;
                await this.unavailable(fresh, fresh.unavailableReason(now) ?? "disabled");
            } else if (result.maxClicks != null && result.clickCount >= result.maxClicks) {
                await this.lifecycle
                    .disableForMaxClicks(link, result.clickCount)
                    .catch((err) => this.logger.error({ err, linkId: link.id }, "disable after max clicks failed"));
            }
        }

        await this.enqueueProcessing(clickId, input.ip);

        const url = withParams(
            destination.url,
            {
                ...input.query,
                ...(link.trackConversions ? { [CLICK_ID_PARAM]: clickId } : {}),
            },
            false,
        );
        return { kind: "redirect", url, clickId };
    }

    /** Politique du workspace (surchargée par le lien) ; sans service : réglage global. */
    private async policyFor(link: Link): Promise<SecurityPolicy | EffectivePolicy> {
        if (this.policies) return this.policies.forLink(link);
        return { mode: this.protection?.enabled ? "PROTECT" : "OFF", protectedDomains: [], allowlist: [], blocklist: [] };
    }

    private async unavailable(link: Link, reason: UnavailableReason): Promise<never> {
        if (link.status === LinkStatus.ACTIVE) {
            try {
                if (reason === "expired") await this.lifecycle.expire(link);
                if (reason === "max_clicks") await this.lifecycle.disableForMaxClicks(link, link.clickCount);
            } catch (err) {
                this.logger.error({ err, linkId: link.id }, "status transition failed");
            }
        }
        throw new LinkUnavailableError(reason);
    }

    private buildClick(
        id: string,
        link: Link,
        input: RedirectInput,
        ua: ReturnType<IUserAgentParser["parse"]>,
        geo: GeoData | null,
        destinationUrl: string | null,
        variant: string | null,
        now: Date,
    ): NewClickEvent {
        return {
            id,
            linkId: link.id,
            ip: this.ipPrivacy.toStored(input.ip),
            ipHash: this.ipPrivacy.hash(input.ip),
            country: geo?.country ?? null,
            countryCode: geo?.countryCode ?? null,
            city: geo?.city ?? null,
            region: geo?.region ?? null,
            latitude: geo?.latitude ?? null,
            longitude: geo?.longitude ?? null,
            cityRisk: geo?.cityRisk ?? null,
            geoGuesses: geo?.geoGuesses ?? null,
            timezone: geo?.timezone ?? null,
            asn: geo?.asn ?? null,
            asOrg: geo?.asOrg ?? null,
            network: geo?.network ?? null,
            language: input.language ?? null,
            userAgent: input.userAgent,
            browser: ua.browser,
            browserVersion: ua.browserVersion,
            os: ua.os,
            osVersion: ua.osVersion,
            device: ua.device,
            deviceModel: ua.deviceModel,
            referer: input.referer,
            refererHost: hostOf(input.referer),
            isBot: ua.isBot || geo?.network === "hosting",
            destinationUrl,
            variant,
            utmSource: utm(input.query.utm_source),
            utmMedium: utm(input.query.utm_medium),
            utmCampaign: utm(input.query.utm_campaign),
            clickedAt: now,
        };
    }

    /** Un échec d'enqueue ne bloque pas la redirection : la maintenance reprendra le clic. */
    private async enqueueProcessing(clickId: string, ip: string): Promise<void> {
        try {
            await this.jobs.enqueue("click.process", { clickId, ip });
        } catch (err) {
            this.logger.error({ err, clickId }, "click.process enqueue failed (will be retried by maintenance)");
        }
    }
}
