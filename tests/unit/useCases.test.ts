import { describe, expect, it } from "bun:test";
import { CreateLinkUseCase } from "../../src/application/links/CreateLink";
import { DestinationGuard } from "../../src/application/links/DestinationGuard";
import { LinkLifecycle } from "../../src/application/links/LinkLifecycle";
import { UpdateLinkUseCase } from "../../src/application/links/UpdateLink";
import { ResolveRedirectUseCase } from "../../src/application/redirect/ResolveRedirect";
import { fillGaps } from "../../src/application/stats/GetLinkStats";
import { DeliverWebhookUseCase } from "../../src/application/webhooks/DeliverWebhook";
import { WebhookEmitter } from "../../src/application/webhooks/WebhookEmitter";
import { DEFAULT_WORKSPACE_ID } from "../../src/domain/entities/Account";
import { LinkStatus } from "../../src/domain/entities/Link";
import { DeliveryStatus } from "../../src/domain/entities/WebhookDelivery";
import { BusinessRuleError, LinkUnavailableError } from "../../src/domain/errors";
import { resolveDestination } from "../../src/domain/routing";
import type { IClickRepository } from "../../src/domain/repositories";
import type { IGeoLocator, IWebhookUrlPolicy } from "../../src/domain/services";
import { networkFromOrg } from "../../src/infrastructure/geo/network";
import { languageOf } from "../../src/interface/http/routes/public.routes";
import { NoopGeoLocator } from "../../src/infrastructure/geo/geolocators";
import { IpPrivacy } from "../../src/infrastructure/security/ip";
import { ScryptPasswordHasher } from "../../src/infrastructure/security/ScryptPasswordHasher";
import { UserAgentParser } from "../../src/infrastructure/visitor/UserAgentParser";
import {
    InMemoryClicks,
    InMemoryLinks,
    InMemoryWebhooks,
    FakeScanner,
    makeLink,
    RecordingJobs,
    silentLogger,
} from "../helpers/fakes";
import { rules } from "../helpers/rules";

const scope = { workspaceId: DEFAULT_WORKSPACE_ID };

const allowAll: IWebhookUrlPolicy = { assertAllowed: async () => {} };
const passwords = new ScryptPasswordHasher();
const guard = (scanner: FakeScanner = new FakeScanner()) => new DestinationGuard(scanner, "https://klio.test");

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";

describe("Link", () => {
    it("with() : null efface, undefined conserve", () => {
        const link = makeLink({ title: "T", webhookUrl: "https://h.com", webhookSecret: "s".repeat(16) });
        const cleared = link.with({ webhookUrl: null, webhookSecret: null, title: undefined });
        expect(cleared.webhookUrl).toBeNull();
        expect(cleared.hasWebhook).toBe(false);
        expect(cleared.title).toBe("T");
    });

    it("unavailableReason", () => {
        const now = new Date("2026-06-01T00:00:00Z");
        expect(makeLink().unavailableReason(now)).toBeNull();
        expect(makeLink({ expiresAt: new Date("2026-05-01T00:00:00Z") }).unavailableReason(now)).toBe("expired");
        expect(makeLink({ maxClicks: 2, clickCount: 2 }).unavailableReason(now)).toBe("max_clicks");
        expect(makeLink({ status: LinkStatus.DISABLED }).unavailableReason(now)).toBe("disabled");
    });
});

describe("routing", () => {
    const routing = {
        rules: [
            { url: "https://fr.example.com", countries: ["FR"] },
            { url: "https://app.example.com", os: ["ios", "android"] },
        ],
        variants: [
            { url: "https://a.example.com", weight: 1 },
            { url: "https://b.example.com", weight: 3 },
        ],
    };

    it("applique la première règle qui correspond", () => {
        expect(resolveDestination("https://d.com", routing, { countryCode: "FR", device: "mobile", os: "ios" })).toEqual({
            url: "https://fr.example.com",
            variant: "rule:0",
        });
        expect(resolveDestination("https://d.com", routing, { countryCode: "DE", device: "mobile", os: "android" }).variant).toBe(
            "rule:1",
        );
    });

    it("tire les variantes selon leur poids", () => {
        const ctx = { countryCode: null, device: "desktop" as const, os: "windows" };
        expect(resolveDestination("https://d.com", routing, ctx, () => 0.1).url).toBe("https://a.example.com");
        expect(resolveDestination("https://d.com", routing, ctx, () => 0.5).url).toBe("https://b.example.com");
    });

    it("sans routage : URL par défaut", () => {
        expect(resolveDestination("https://d.com", null, { countryCode: null, device: "desktop", os: null })).toEqual({
            url: "https://d.com",
            variant: null,
        });
    });
});

describe("CreateLinkUseCase", () => {
    it("réessaie en cas de collision de code et génère un secret de webhook", async () => {
        const links = new InMemoryLinks();
        links.collisions = 2;
        const uc = new CreateLinkUseCase(links, guard(), allowAll, passwords);
        const { link, generatedWebhookSecret } = await uc.execute({
            targetUrl: "https://example.com",
            webhookUrl: "https://hooks.example.com",
        }, scope);
        expect(link.code).toHaveLength(8);
        expect(link.workspaceId).toBe(scope.workspaceId);
        expect(link.maxClicks).toBeNull();
        expect(generatedWebhookSecret).toStartWith("whsec_");
        expect(link.webhookSecret).toBe(generatedWebhookSecret!);
    });

    it("refuse les alias réservés, les boucles et les URL dangereuses", async () => {
        const unsafe = new FakeScanner({ "https://evil.com": ["BLOCK", 100] });
        const uc = new CreateLinkUseCase(new InMemoryLinks(), guard(), allowAll, passwords);
        await expect(uc.execute({ targetUrl: "https://e.com", alias: "api" }, scope)).rejects.toBeInstanceOf(BusinessRuleError);
        await expect(uc.execute({ targetUrl: "https://klio.test/abc" }, scope)).rejects.toBeInstanceOf(BusinessRuleError);
        const unsafeUc = new CreateLinkUseCase(new InMemoryLinks(), guard(unsafe), allowAll, passwords);
        await expect(unsafeUc.execute({ targetUrl: "https://evil.com" }, scope)).rejects.toMatchObject({ code: "UNSAFE_URL" });
    });
});

describe("UpdateLinkUseCase", () => {
    it("réactive un lien désactivé par maxClicks quand on relève la limite", async () => {
        const link = makeLink({ status: LinkStatus.DISABLED, maxClicks: 3, clickCount: 3 });
        const uc = new UpdateLinkUseCase(new InMemoryLinks([link]), guard(), passwords);
        const updated = await uc.execute(link.id, { maxClicks: 10 });
        expect(updated.status).toBe(LinkStatus.ACTIVE);
    });

    it("refuse de réactiver un lien dont la limite est toujours atteinte", async () => {
        const link = makeLink({ status: LinkStatus.DISABLED, maxClicks: 3, clickCount: 3 });
        const uc = new UpdateLinkUseCase(new InMemoryLinks([link]), guard(), passwords);
        await expect(uc.execute(link.id, { maxClicks: 2 })).rejects.toMatchObject({ code: "MAX_CLICKS_REACHED" });
    });

    it("password: null retire la protection", async () => {
        const link = makeLink({ passwordHash: await passwords.hash("secret12") });
        const uc = new UpdateLinkUseCase(new InMemoryLinks([link]), guard(), passwords);
        expect((await uc.execute(link.code, { password: null })).passwordHash).toBeNull();
    });

    /** Le lien est bloqué par l'anti-phishing entre la lecture et l'écriture d'une modification. */
    function blockedDuringEdit() {
        const link = makeLink({ status: LinkStatus.ACTIVE });
        const links = new InMemoryLinks([link]);
        const racing = {
            hash: async () => {
                links.byId.set(link.id, link.with({ status: LinkStatus.BLOCKED, blockedReason: "phishing" }));
                return "hash";
            },
            verify: async () => true,
        };
        return { link, links, uc: new UpdateLinkUseCase(links, guard(), racing) };
    }

    it("modifier un lien ne lève pas un blocage survenu entre-temps", async () => {
        const { link, links, uc } = blockedDuringEdit();
        const saved = await uc.execute(link.id, { title: "New", password: "secret12" });
        expect(saved).toMatchObject({ title: "New", status: LinkStatus.BLOCKED, blockedReason: "phishing" });
        expect(links.byId.get(link.id)!.status).toBe(LinkStatus.BLOCKED);
    });

    it("un changement de statut est refusé si le lien a été bloqué entre-temps", async () => {
        const { link, links, uc } = blockedDuringEdit();
        await expect(uc.execute(link.id, { status: LinkStatus.ACTIVE, password: "secret12" })).rejects.toMatchObject({ code: "LINK_CHANGED" });
        expect(links.byId.get(link.id)!.status).toBe(LinkStatus.BLOCKED);
    });
});

function redirectSetup(linkOverrides = {}, geo: IGeoLocator = new NoopGeoLocator()) {
    const link = makeLink(linkOverrides);
    const links = new InMemoryLinks([link]);
    const clicks = new InMemoryClicks(links);
    const jobs = new RecordingJobs();
    const webhooks = new InMemoryWebhooks();
    const lifecycle = new LinkLifecycle(links, new WebhookEmitter(webhooks, jobs));
    const uc = new ResolveRedirectUseCase(
        links,
        clicks as unknown as IClickRepository,
        jobs,
        geo,
        new UserAgentParser(),
        new IpPrivacy("secret-secret-secret", "anonymized"),
        passwords,
        lifecycle,
        silentLogger,
    );
    const input = (ua = DESKTOP, extra = {}) => ({
        code: link.code,
        ip: "203.0.113.9",
        userAgent: ua,
        referer: null,
        query: {},
        ...extra,
    });
    return { link, links, clicks, jobs, webhooks, uc, input };
}

describe("ResolveRedirectUseCase", () => {
    it("redirige, enregistre le clic et planifie son traitement", async () => {
        const { uc, input, clicks, jobs, links, link } = redirectSetup({ trackConversions: true });
        const out = await uc.execute(input(IPHONE, { query: { ref: "mail" } }));
        expect(out.kind).toBe("redirect");
        if (out.kind !== "redirect") return;
        expect(out.url).toBe(`https://example.com/?ref=mail&klio_id=${out.clickId}`);
        expect(clicks.clicks[0]).toMatchObject({ device: "mobile", os: "iOS", ip: "203.0.113.0", isBot: false });
        expect(jobs.jobs[0]).toMatchObject({ name: "click.process" });
        expect((await links.findById(link.id))!.clickCount).toBe(1);
    });

    it("un robot est tracé mais ne consomme pas de clic", async () => {
        const { uc, input, clicks, links, link } = redirectSetup({ maxClicks: 1 });
        await uc.execute(input("Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)"));
        expect(clicks.clicks[0]!.isBot).toBe(true);
        expect((await links.findById(link.id))!.clickCount).toBe(0);
    });

    it("sert l'aperçu Open Graph aux robots si le lien en a un", async () => {
        const { uc, input } = redirectSetup({ title: "Promo" });
        expect((await uc.execute(input("facebookexternalhit/1.1"))).kind).toBe("preview");
    });

    it("un robot ne reçoit jamais la destination d'un lien à clics limités", async () => {
        const { uc, input, links, link } = redirectSetup({ maxClicks: 1 });
        for (const ua of ["curl/8.0", "facebookexternalhit/1.1"]) {
            expect(await uc.execute(input(ua))).toMatchObject({ kind: "preview", url: null });
        }
        expect((await links.findById(link.id))!.clickCount).toBe(0);
    });

    it("désactive le lien au dernier clic autorisé et émet link.disabled", async () => {
        const { uc, input, links, link, webhooks } = redirectSetup({
            maxClicks: 1,
            webhookUrl: "https://h.example.com",
            webhookSecret: "s".repeat(16),
        });
        await uc.execute(input());
        expect((await links.findById(link.id))!.status).toBe(LinkStatus.DISABLED);
        expect([...webhooks.rows.values()].map((d) => d.event)).toContain("link.disabled");
        await expect(uc.execute(input())).rejects.toBeInstanceOf(LinkUnavailableError);
    });

    it("expire un lien échu", async () => {
        const { uc, input, links, link } = redirectSetup({ expiresAt: new Date("2020-01-01T00:00:00Z") });
        await expect(uc.execute(input())).rejects.toMatchObject({ reason: "expired" });
        expect((await links.findById(link.id))!.status).toBe(LinkStatus.EXPIRED);
    });

    it("enregistre langue, versions, modèle et UTM du clic", async () => {
        const { uc, input, clicks } = redirectSetup();
        await uc.execute(input(IPHONE, { language: "fr-FR", query: { utm_source: "newsletter", utm_campaign: "spring" } }));
        expect(clicks.clicks[0]).toMatchObject({
            language: "fr-FR",
            osVersion: "17.0",
            deviceModel: "Apple iPhone",
            utmSource: "newsletter",
            utmMedium: null,
            utmCampaign: "spring",
        });
    });

    it("utilise le pays du CDN quand la base ne le donne pas", async () => {
        const { uc, input, clicks } = redirectSetup();
        await uc.execute(input(DESKTOP, { edgeCountryCode: "GH" }));
        expect(clicks.clicks[0]).toMatchObject({ countryCode: "GH", country: "Ghana" });
        await uc.execute(input(DESKTOP, { edgeCountryCode: "XX" }));
        expect(clicks.clicks[1]!.countryCode).toBeNull();
    });

    it("un clic depuis un centre de données compte comme robot (scanner de messagerie)", async () => {
        const hosting: IGeoLocator = {
            sources: [],
            lookupSync: () => ({ country: "United States", countryCode: "US", city: null, asn: 8075, asOrg: "Microsoft Corporation", network: "hosting" }),
            lookup: async () => null,
        };
        const { uc, input, clicks, links, link } = redirectSetup({ maxClicks: 1 }, hosting);
        // Le scanner voit une page à valider, sans destination, et ne consomme rien.
        expect((await uc.execute(input(DESKTOP))).kind).toBe("confirm");
        expect((await links.findById(link.id))!.clickCount).toBe(0);
        // La personne derrière un VPN valide : son clic est compté, et la limite s'applique.
        expect((await uc.execute(input(DESKTOP, { confirmed: true }))).kind).toBe("redirect");
        expect(clicks.clicks[0]).toMatchObject({ isBot: true, asn: 8075, network: "hosting" });
        expect((await links.findById(link.id))!.clickCount).toBe(1);
        await expect(uc.execute(input(DESKTOP, { confirmed: true }))).rejects.toBeInstanceOf(LinkUnavailableError);
    });

    it("protège par mot de passe", async () => {
        const { uc, input } = redirectSetup({ passwordHash: await passwords.hash("hunter22") });
        expect(await uc.execute(input())).toMatchObject({ kind: "password", invalid: false });
        expect(await uc.execute(input(DESKTOP, { password: "nope" }))).toMatchObject({ kind: "password", invalid: true });
        expect((await uc.execute(input(DESKTOP, { password: "hunter22" }))).kind).toBe("redirect");
    });
});

describe("métadonnées de clic", () => {
    it("lit la première langue d'Accept-Language", () => {
        expect(languageOf({ "accept-language": "fr-fr,fr;q=0.9,en;q=0.8" })).toBe("fr-FR");
        expect(languageOf({ "accept-language": "EN" })).toBe("en");
        expect(languageOf({ "accept-language": "*" })).toBeNull();
        expect(languageOf({})).toBeNull();
    });

    it("reconnaît les réseaux d'hébergement et de scanners", () => {
        expect(networkFromOrg("Amazon.com, Inc.", rules.networks)).toBe("hosting");
        expect(networkFromOrg("Microsoft Corporation", rules.networks)).toBe("hosting");
        expect(networkFromOrg("Proofpoint, Inc.", rules.networks)).toBe("hosting");
        expect(networkFromOrg("Zscaler, Inc.", rules.networks)).toBe("isp");
        expect(networkFromOrg("Orange S.A.", rules.networks)).toBe("isp");
        expect(networkFromOrg("Safaricom Limited", rules.networks)).toBe("mobile");
    });
});

describe("DeliverWebhookUseCase", () => {
    async function setup(statusCode: number | Error) {
        const link = makeLink({ webhookUrl: "https://h.example.com", webhookSecret: "s".repeat(16) });
        const webhooks = new InMemoryWebhooks();
        const jobs = new RecordingJobs();
        const delivery = (await new WebhookEmitter(webhooks, jobs).emit(link, "webhook.test", {}))!;
        const transport = {
            send: async () => {
                if (statusCode instanceof Error) throw statusCode;
                return { statusCode };
            },
        };
        const uc = new DeliverWebhookUseCase(webhooks, new InMemoryLinks([link]), allowAll, transport);
        return { uc, webhooks, id: delivery.id };
    }

    it("une seule ligne par événement, marquée DELIVERED", async () => {
        const { uc, webhooks, id } = await setup(200);
        expect(await uc.execute({ deliveryId: id, finalAttempt: false })).toBe("delivered");
        expect(webhooks.rows.size).toBe(1);
        expect(webhooks.rows.get(id)).toMatchObject({ status: DeliveryStatus.DELIVERED, attempts: 1 });
    });

    it("réessaie puis échoue à la dernière tentative", async () => {
        const { uc, webhooks, id } = await setup(500);
        expect(await uc.execute({ deliveryId: id, finalAttempt: false })).toBe("retry");
        expect(webhooks.rows.get(id)).toMatchObject({ status: DeliveryStatus.PENDING, lastStatusCode: 500 });
        expect(await uc.execute({ deliveryId: id, finalAttempt: true })).toBe("failed");
        expect(webhooks.rows.get(id)).toMatchObject({ status: DeliveryStatus.FAILED, attempts: 2 });
    });

    it("une erreur réseau est retentée", async () => {
        const { uc, id } = await setup(new Error("ECONNREFUSED"));
        expect(await uc.execute({ deliveryId: id, finalAttempt: false })).toBe("retry");
    });
});

describe("fillGaps", () => {
    it("découpe les jours dans le fuseau demandé, changement d'heure compris, fin exclue", () => {
        // Paris passe à l'heure d'été le 29 mars 2026 : ce jour dure 23 heures.
        const from = new Date("2026-03-27T23:00:00Z");
        const to = new Date("2026-03-30T22:00:00Z");
        const rows = [{ bucket: new Date("2026-03-28T23:00:00Z"), clicks: 4, uniqueVisitors: 2 }];
        const filled = fillGaps(rows, from, to, "day", "Europe/Paris");
        expect(filled.map((r) => [r.bucket.toISOString(), r.clicks])).toEqual([
            ["2026-03-27T23:00:00.000Z", 0],
            ["2026-03-28T23:00:00.000Z", 4],
            ["2026-03-29T22:00:00.000Z", 0],
        ]);
    });

    it("complète les heures sans clic", () => {
        const from = new Date("2026-01-01T00:30:00Z");
        const to = new Date("2026-01-01T03:10:00Z");
        const rows = [{ bucket: new Date("2026-01-01T02:00:00Z"), clicks: 4, uniqueVisitors: 2 }];
        const filled = fillGaps(rows, from, to, "hour");
        expect(filled.map((r) => r.clicks)).toEqual([0, 0, 4, 0]);
    });
});
