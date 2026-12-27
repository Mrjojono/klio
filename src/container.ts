import { existsSync } from "node:fs";
import { QrPlaces } from "./application/links/QrPlaces";
import { PrismaQrPlaceRepository } from "./infrastructure/persistence/PrismaQrPlaceRepository";
import { createHmac } from "node:crypto";
import { BuildEvidenceReportUseCase } from "./application/anchors/EvidenceReport";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import pino from "pino";
import {
    BuildVerificationReportUseCase,
    GetAuditProofUseCase,
    GetClickProofUseCase,
    VerifyProofUseCase,
} from "./application/anchors/Proofs";
import { Accounts } from "./application/accounts/Accounts";
import { Authenticator } from "./application/accounts/Authenticator";
import { SessionTokens } from "./application/accounts/tokens";
import { InvitationMailer } from "./application/accounts/InvitationMailer";
import { PasswordPolicy } from "./application/accounts/PasswordPolicy";
import { PasswordReset } from "./application/accounts/PasswordReset";
import { WorkspaceAdmin } from "./application/accounts/WorkspaceAdmin";
import { AuditLog } from "./application/audit/AuditLog";
import { RunAnchoringUseCase } from "./application/anchors/RunAnchoring";
import { CampaignAdmin, CampaignTracker, SendCampaignEmailUseCase } from "./application/campaigns/Campaigns";
import { ProcessClickUseCase } from "./application/clicks/ProcessClick";
import { TrackConversionUseCase } from "./application/conversions/TrackConversion";
import { ConfigureWebhookUseCase } from "./application/links/ConfigureWebhook";
import { CreateLinkUseCase } from "./application/links/CreateLink";
import { DestinationGuard } from "./application/links/DestinationGuard";
import type { DetectionRules } from "./domain/security/rules";
import { DetectionRulesService } from "./application/security/DetectionRulesService";
import { LinkGroups } from "./application/links/LinkGroups";
import { RenderDomainHosting } from "./infrastructure/hosting/RenderDomainHosting";
import { ClickSpikeAdmin, DetectClickSpikesUseCase, SpikeMailer } from "./application/stats/ClickSpikes";
import { RollupClicksUseCase } from "./application/stats/RollupClicks";
import { PrismaLinkFolderRepository, PrismaMarketingCampaignRepository } from "./infrastructure/persistence/PrismaLinkGroupRepositories";
import { PrismaDetectionRulesRepository } from "./infrastructure/persistence/PrismaDetectionRulesRepository";
import { LinkLifecycle } from "./application/links/LinkLifecycle";
import { UpdateLinkUseCase } from "./application/links/UpdateLink";
import { CheckMailUseCase } from "./application/mail/CheckMail";
import { RewriteEmailUseCase } from "./application/mail/RewriteEmail";
import { RunMaintenanceUseCase } from "./application/maintenance/RunMaintenance";
import { ResolveRedirectUseCase } from "./application/redirect/ResolveRedirect";
import { ReportAbuseUseCase, ResolveAbuseReportUseCase } from "./application/security/AbuseReports";
import { ClickProtection } from "./application/security/ClickProtection";
import { SafeLinks } from "./application/security/SafeLinks";
import { ScanLinkUseCase } from "./application/security/ScanLink";
import { SecurityPolicies } from "./application/security/SecurityPolicies";
import { Metrics } from "./infrastructure/observability/metrics";
import { CustomDomains } from "./application/domains/CustomDomains";
import { NodeDnsTxtResolver } from "./infrastructure/dns/NodeDnsTxtResolver";
import { PrismaCustomDomainRepository } from "./infrastructure/persistence/PrismaCustomDomainRepository";
import type { IDnsTxtResolver, IDomainHosting } from "./domain/services";
import { PrismaSecurityPolicyRepository } from "./infrastructure/persistence/PrismaSecurityPolicyRepository";
import { DeliverSecurityAlertUseCase, SecurityAlerts } from "./application/security/SecurityAlerts";
import { UrlScanner } from "./application/security/UrlScanner";
import { GetLinkStatsUseCase } from "./application/stats/GetLinkStats";
import { GetOverviewUseCase } from "./application/stats/GetOverview";
import { DeliverWebhookUseCase, RedeliverWebhookUseCase } from "./application/webhooks/DeliverWebhook";
import { WebhookEmitter } from "./application/webhooks/WebhookEmitter";
import type { Env } from "./config/env";
import type {
    IAnchorRegistry,
    IRegistryMonitor,
    IStateStore,
    IDomainAgeLookup,
    IEventBus,
    IGeoLocator,
    IJobQueue,
    IMailer,
    IRedirectResolver,
    IScreenshotter,
    ISyncableThreatSource,
    IThreatSource,
    IWebhookTransport,
    IWebhookUrlPolicy,
    Logger,
} from "./domain/services";
import { KlioRegistryClient } from "./infrastructure/blockchain/KlioRegistryClient";
import { IpApiGeoLocator, LocalGeoLocator, LocalNetworkGeoLocator, NoopGeoLocator } from "./infrastructure/geo/geolocators";
import { PrismaAccountRepository } from "./infrastructure/persistence/PrismaAccountRepository";
import { PrismaAnchorRepository } from "./infrastructure/persistence/PrismaAnchorRepository";
import { PrismaAuditRepository } from "./infrastructure/persistence/PrismaAuditRepository";
import { RedisStateStore } from "./infrastructure/persistence/RedisStateStore";
import { WatchRegistryUseCase } from "./application/anchors/WatchRegistry";
import { PrismaClickAnalytics } from "./infrastructure/persistence/PrismaClickAnalytics";
import { PrismaClickRepository } from "./infrastructure/persistence/PrismaClickRepository";
import { PrismaConversionRepository } from "./infrastructure/persistence/PrismaConversionRepository";
import { PrismaLinkRepository } from "./infrastructure/persistence/PrismaLinkRepository";
import { PrismaWebhookRepository } from "./infrastructure/persistence/PrismaWebhookRepository";
import { BullMQJobQueue } from "./infrastructure/queue/BullMQJobQueue";
import { RedisEventBus } from "./infrastructure/realtime/RedisEventBus";
import { PrismaClickSpikeRepository } from "./infrastructure/persistence/PrismaClickSpikeRepository";
import { NodemailerMailer } from "./infrastructure/mail/NodemailerMailer";
import { WorkspaceWebhooks } from "./application/webhooks/WorkspaceWebhooks";
import { PrismaWebhookEndpointRepository } from "./infrastructure/persistence/PrismaWebhookEndpointRepository";
import { WebhookHealth } from "./application/webhooks/WebhookHealth";
import { PrismaWebhookAlertRepository } from "./infrastructure/persistence/PrismaWebhookAlertRepository";
import { ReportSchedules } from "./application/reports/ReportSchedules";
import { SendDueReportsUseCase } from "./application/reports/SendDueReports";
import { PrismaReportScheduleRepository } from "./infrastructure/persistence/PrismaReportScheduleRepository";
import { PrismaCampaignRepository } from "./infrastructure/persistence/PrismaCampaignRepository";
import {
    PrismaAbuseReportRepository,
    PrismaScanRepository,
    PrismaSecurityEventRepository,
} from "./infrastructure/persistence/PrismaSecurityRepositories";
import { GotenbergScreenshotter } from "./infrastructure/threats/GotenbergScreenshotter";
import { HttpRedirectResolver } from "./infrastructure/threats/HttpRedirectResolver";
import { RdapDomainAge } from "./infrastructure/threats/RdapDomainAge";
import { SafeBrowsingSource } from "./infrastructure/threats/SafeBrowsingSource";
import { TextFeedSource } from "./infrastructure/threats/TextFeedSource";
import { UrlhausSource } from "./infrastructure/threats/UrlhausSource";
import { IpPrivacy } from "./infrastructure/security/ip";
import { ScryptPasswordHasher } from "./infrastructure/security/ScryptPasswordHasher";
import { WebhookUrlPolicy } from "./infrastructure/security/WebhookUrlPolicy";
import { UserAgentParser } from "./infrastructure/visitor/UserAgentParser";
import { FetchWebhookTransport } from "./infrastructure/webhooks/FetchWebhookTransport";

/** Remplacements possibles (tests, outils) pour les services qui sortent du processus. */
export type ContainerOverrides = Partial<{
    logger: Logger & pino.Logger;
    jobs: IJobQueue;
    eventBus: IEventBus;
    geo: IGeoLocator;
    registry: IAnchorRegistry | null;
    registryMonitor: IRegistryMonitor | null;
    state: IStateStore;
    threatSources: IThreatSource[];
    redirectResolver: IRedirectResolver;
    domainAge: IDomainAgeLookup | null;
    screenshotter: IScreenshotter | null;
    mailer: IMailer | null;
    webhookPolicy: IWebhookUrlPolicy;
    webhookTransport: IWebhookTransport;
    dns: IDnsTxtResolver;
    domainHosting: IDomainHosting | null;
}>;

export function redisConnection(env: Env) {
    const options = { maxRetriesPerRequest: null };
    return env.REDIS_URL
        ? new Redis(env.REDIS_URL, options)
        : new Redis({ host: env.REDIS_HOST, port: env.REDIS_PORT, ...options });
}

/** Base principale, puis celles que `bun run geo:download` a pu télécharger. */
function cityBases(env: Env): string[] {
    const extra = [env.GEOIP_GEOLITE_DB_PATH, env.GEOIP_IP2LOCATION_DB_PATH].filter((path) => existsSync(path));
    return [...new Set([env.GEOIP_DB_PATH!, ...extra])];
}

async function createGeoLocator(env: Env, networks: () => DetectionRules["networks"]): Promise<IGeoLocator> {
    if (env.GEO_PROVIDER === "none") return new NoopGeoLocator();
    const geo =
        env.GEO_PROVIDER === "maxmind"
            ? await LocalGeoLocator.open(cityBases(env), env.GEOIP_ASN_DB_PATH, networks)
            : new IpApiGeoLocator();
    // En local, les clics viennent de 127.0.0.1 : on géolocalise l'adresse publique de la machine.
    return env.NODE_ENV === "development" ? new LocalNetworkGeoLocator(geo) : geo;
}

export async function createContainer(env: Env, overrides: ContainerOverrides = {}) {
    const logger = overrides.logger ?? pino({ level: env.LOG_LEVEL });
    const prisma = new PrismaClient();
    const redis = redisConnection(env);
    const redisSubscriber = redisConnection(env);

    const bullmq = overrides.jobs ? null : new BullMQJobQueue(redis);
    const jobs: IJobQueue = overrides.jobs ?? bullmq!;
    const eventBus = overrides.eventBus ?? new RedisEventBus(redis, redisSubscriber, logger);
    const geo = overrides.geo ?? (await createGeoLocator(env, () => detection.current().networks));
    const registry =
        overrides.registry !== undefined
            ? overrides.registry
            : env.anchoringOnChain
              ? new KlioRegistryClient({
                    chain: env.ANCHOR_CHAIN,
                    rpcUrl: env.ANCHOR_RPC_URL,
                    address: env.KLIO_REGISTRY_ADDRESS as `0x${string}`,
                    signer: env.anchorSigner!,
                })
              : null;
    /** Le client réel sert aussi de moniteur ; les tests peuvent en fournir un. */
    const registryMonitor: IRegistryMonitor | null =
        overrides.registryMonitor !== undefined
            ? overrides.registryMonitor
            : registry instanceof KlioRegistryClient
              ? registry
              : null;
    const state: IStateStore = overrides.state ?? new RedisStateStore(redis);
    // Clés dérivées du secret principal : une seule valeur à gérer en production.
    const derivedKey = (purpose: string) => createHmac("sha256", env.IP_HASH_SECRET).update(`klio:${purpose}`).digest();

    const feeds: ISyncableThreatSource[] = overrides.threatSources
        ? []
        : env.threatFeeds.map((f) => new TextFeedSource(f.name, f.url, redis, logger));
    const threatSources: IThreatSource[] = overrides.threatSources ?? [
        ...feeds,
        ...(env.URLHAUS_AUTH_KEY ? [new UrlhausSource(env.URLHAUS_AUTH_KEY, redis, () => detection.current().scores.urlhaus_known)] : []),
        ...(env.SAFE_BROWSING_API_KEY ? [new SafeBrowsingSource(env.SAFE_BROWSING_API_KEY)] : []),
    ];
    const httpResolver = new HttpRedirectResolver(env.ALLOW_PRIVATE_WEBHOOK_URLS);
    const redirectResolver = overrides.redirectResolver ?? httpResolver;
    const domainAge =
        overrides.domainAge !== undefined
            ? overrides.domainAge
            : env.DOMAIN_AGE_CHECK
              ? new RdapDomainAge(env.RDAP_BASE_URL, redis)
              : null;
    const screenshotter =
        overrides.screenshotter !== undefined
            ? overrides.screenshotter
            : env.SCREENSHOT_URL
              ? new GotenbergScreenshotter(env.SCREENSHOT_URL, httpResolver)
              : null;
    const nodemailer = overrides.mailer === undefined && env.SMTP_URL ? new NodemailerMailer(env.SMTP_URL) : null;
    const mailer: IMailer | null = overrides.mailer !== undefined ? overrides.mailer : nodemailer;
    const webhookPolicy = overrides.webhookPolicy ?? new WebhookUrlPolicy(env.ALLOW_PRIVATE_WEBHOOK_URLS);
    const webhookTransport = overrides.webhookTransport ?? new FetchWebhookTransport();
    const passwords = new ScryptPasswordHasher();
    const ipPrivacy = new IpPrivacy(env.IP_HASH_SECRET, env.IP_STORAGE);
    const userAgents = new UserAgentParser();

    const repos = {
        links: new PrismaLinkRepository(prisma),
        clicks: new PrismaClickRepository(prisma),
        anchors: new PrismaAnchorRepository(prisma),
        webhooks: new PrismaWebhookRepository(prisma),
        webhookEndpoints: new PrismaWebhookEndpointRepository(prisma),
        webhookAlerts: new PrismaWebhookAlertRepository(prisma),
        conversions: new PrismaConversionRepository(prisma),
        analytics: new PrismaClickAnalytics(prisma, env.ANALYTICS_ROLLUP_AFTER_DAYS),
        scans: new PrismaScanRepository(prisma),
        securityEvents: new PrismaSecurityEventRepository(prisma),
        abuseReports: new PrismaAbuseReportRepository(prisma),
        campaigns: new PrismaCampaignRepository(prisma),
        audit: new PrismaAuditRepository(prisma),
        accounts: new PrismaAccountRepository(prisma),
        securityPolicies: new PrismaSecurityPolicyRepository(prisma),
        detectionRules: new PrismaDetectionRulesRepository(prisma),
        folders: new PrismaLinkFolderRepository(prisma),
        qrPlaces: new PrismaQrPlaceRepository(prisma),
        clickSpikes: new PrismaClickSpikeRepository(prisma),
        reportSchedules: new PrismaReportScheduleRepository(prisma),
        marketingCampaigns: new PrismaMarketingCampaignRepository(prisma),
        domains: new PrismaCustomDomainRepository(prisma),
    };
    const sessions = new SessionTokens(derivedKey("session"), env.ADMIN_API_KEY);
    const auth = new Authenticator(repos.accounts, sessions, env.ADMIN_API_KEY);
    const audit = new AuditLog(repos.audit, logger);
    // Règles de détection en base (ADR-010) : absentes ou invalides, le démarrage s'arrête.
    const detection = new DetectionRulesService(repos.detectionRules, audit, logger);
    await detection.load();
    const metrics = new Metrics();
    const domains = new CustomDomains(
        repos.domains,
        overrides.dns ?? new NodeDnsTxtResolver(),
        new URL(env.PUBLIC_BASE_URL).hostname.toLowerCase(),
        logger,
        overrides.domainHosting !== undefined
            ? overrides.domainHosting
            : env.RENDER_API_KEY && env.RENDER_SERVICE_ID
              ? new RenderDomainHosting(env.RENDER_API_KEY, env.RENDER_SERVICE_ID, logger)
              : null,
    );

    const publicUrl = new URL(env.PUBLIC_BASE_URL);
    const scanner = new UrlScanner(
        threatSources,
        redirectResolver,
        domainAge,
        screenshotter,
        repos.scans,
        {
            ownHost: publicUrl.hostname.toLowerCase(),
            protectedDomains: env.PROTECTED_DOMAINS,
            rules: () => detection.current(),
            allowlist: env.SCAN_ALLOWLIST,
            blocklist: env.SCAN_BLOCKLIST,
            thresholds: { warn: env.RISK_WARN_SCORE, block: env.RISK_BLOCK_SCORE },
            resolveRedirects: env.RESOLVE_REDIRECTS,
            cacheTtlMs: env.SCAN_CACHE_TTL_MINUTES * 60_000,
            failMode: env.SCAN_FAIL_MODE,
        },
        logger,
        audit,
    );
    const alerts = new SecurityAlerts(jobs, Boolean(env.SECURITY_WEBHOOK_URL), logger);
    const protection = new ClickProtection(
        scanner,
        repos.securityEvents,
        alerts,
        derivedKey("ack"),
        { enabled: env.CLICK_PROTECTION, timeoutMs: env.CLICK_SCAN_TIMEOUT_MS },
        logger,
        audit,
        (action) => metrics.securityDecisions.inc({ action }),
    );
    // Mode par défaut d'un workspace sans politique : celui du serveur (ADR-007).
    const policies = new SecurityPolicies(
        repos.securityPolicies,
        { serverDefault: env.CLICK_PROTECTION ? "PROTECT" : "OFF", thresholds: { warn: env.RISK_WARN_SCORE, block: env.RISK_BLOCK_SCORE }, detection },
        audit,
    );
    const safeLinks = new SafeLinks(derivedKey("safelink"), env.PUBLIC_BASE_URL, protection, [
        ...env.REWRITE_SKIP_DOMAINS,
        ...env.PROTECTED_DOMAINS,
    ]);

    const emitter = new WebhookEmitter(repos.webhooks, jobs, repos.webhookEndpoints);
    const webhookHealth = new WebhookHealth(repos.webhookAlerts, repos.accounts, alerts, mailer, audit, { from: env.MAIL_FROM, consoleUrl: env.CONSOLE_URL }, logger);
    const lifecycle = new LinkLifecycle(repos.links, emitter, alerts, audit);
    const destinations = new DestinationGuard(scanner, env.PUBLIC_BASE_URL, logger, async (id) => {
        // À la création, le mode n'entre pas en jeu (PROTECT) : seuls les listes et les règles du workspace.
        const policy = await policies.effective(id, "PROTECT");
        return { blocklist: policy.blocklist, review: (scan) => policies.adjust(scan, policy) };
    });
    const campaignTracker = new CampaignTracker(repos.campaigns, userAgents, alerts);

    const passwordPolicy = new PasswordPolicy(() => detection.current().passwordWords);
    const useCases = {
        passwordReset: new PasswordReset(repos.accounts, passwords, passwordPolicy, mailer, { from: env.MAIL_FROM, consoleUrl: env.CONSOLE_URL }, logger),
        accounts: new Accounts(repos.accounts, passwords, auth, passwordPolicy, { adminApiKey: env.ADMIN_API_KEY, allowSignup: env.ALLOW_SIGNUP }),
        workspaces: new WorkspaceAdmin(repos.accounts, new InvitationMailer(mailer, { from: env.MAIL_FROM, consoleUrl: env.CONSOLE_URL }, logger)),
        createLink: new CreateLinkUseCase(repos.links, destinations, webhookPolicy, passwords, domains, repos.folders, audit, repos.qrPlaces),
        updateLink: new UpdateLinkUseCase(repos.links, destinations, passwords, audit, domains, repos.folders, repos.qrPlaces),
        configureWebhook: new ConfigureWebhookUseCase(repos.links, webhookPolicy),
        resolveRedirect: new ResolveRedirectUseCase(
            repos.links,
            repos.clicks,
            jobs,
            geo,
            userAgents,
            ipPrivacy,
            passwords,
            lifecycle,
            logger,
            protection,
            policies,
        ),
        processClick: new ProcessClickUseCase(repos.clicks, repos.links, geo, eventBus, emitter, logger),
        getLinkStats: new GetLinkStatsUseCase(repos.links, repos.analytics, repos.webhooks),
        getOverview: new GetOverviewUseCase(repos.analytics),
        rollupClicks: new RollupClicksUseCase(repos.analytics),
        detectClickSpikes: new DetectClickSpikesUseCase(
            repos.clickSpikes,
            repos.links,
            emitter,
            alerts,
            new SpikeMailer(mailer, { from: env.MAIL_FROM, consoleUrl: env.CONSOLE_URL }, repos.accounts, logger),
            logger,
        ),
        sendDueReports: new SendDueReportsUseCase(
            repos.reportSchedules,
            repos.analytics,
            repos.marketingCampaigns,
            repos.folders,
            repos.accounts,
            mailer,
            { from: env.MAIL_FROM, consoleUrl: env.CONSOLE_URL },
            logger,
        ),
        trackConversion: new TrackConversionUseCase(repos.clicks, repos.links, repos.conversions, emitter),
        deliverWebhook: new DeliverWebhookUseCase(repos.webhooks, repos.links, webhookPolicy, webhookTransport, webhookHealth, repos.webhookEndpoints),
        redeliverWebhook: new RedeliverWebhookUseCase(repos.webhooks, repos.links, jobs),
        runMaintenance: new RunMaintenanceUseCase(
            repos.links,
            repos.clicks,
            lifecycle,
            jobs,
            logger,
            env.LINK_RESCAN_HOURS * 3_600_000,
            domains,
        ),
        runAnchoring: new RunAnchoringUseCase(
            repos.clicks,
            repos.anchors,
            registry,
            logger,
            { batchSize: env.ANCHOR_BATCH_SIZE },
            repos.audit,
        ),
        getAuditProof: new GetAuditProofUseCase(repos.audit, repos.anchors, registry),
        evidenceReport: new BuildEvidenceReportUseCase(repos.links, repos.clicks, repos.audit, repos.anchors, registry),
        watchRegistry: registryMonitor
            ? new WatchRegistryUseCase(
                  registryMonitor,
                  repos.anchors,
                  state,
                  alerts,
                  logger,
                  {
                      trustedAnchorers: env.KLIO_TRUSTED_ANCHORERS,
                      fromBlock: env.KLIO_REGISTRY_FROM_BLOCK,
                      chunkSize: env.REGISTRY_LOG_CHUNK,
                  },
                  audit,
              )
            : null,
        getClickProof: new GetClickProofUseCase(repos.clicks, repos.links, repos.anchors, registry),
        verificationReport: new BuildVerificationReportUseCase(repos.clicks, repos.links, repos.anchors, registry),
        verifyProof: new VerifyProofUseCase(registry),

        scanLink: new ScanLinkUseCase(repos.links, scanner, lifecycle, policies),
        reportAbuse: new ReportAbuseUseCase(
            repos.links,
            repos.abuseReports,
            lifecycle,
            jobs,
            alerts,
            env.ABUSE_REPORT_THRESHOLD,
            logger,
            audit,
        ),
        resolveAbuse: new ResolveAbuseReportUseCase(repos.links, repos.abuseReports, lifecycle, audit),
        deliverSecurityAlert: new DeliverSecurityAlertUseCase(
            env.SECURITY_WEBHOOK_URL && env.SECURITY_WEBHOOK_SECRET
                ? { url: env.SECURITY_WEBHOOK_URL, secret: env.SECURITY_WEBHOOK_SECRET }
                : null,
            webhookPolicy,
            webhookTransport,
        ),
        rewriteEmail: new RewriteEmailUseCase(safeLinks),
        checkMail: new CheckMailUseCase(
            scanner,
            safeLinks,
            campaignTracker,
            repos.scans,
            mailer,
            { from: env.MAIL_FROM ?? null, allowedDomains: env.checkMailDomains, ownOrigin: publicUrl.origin },
            logger,
        ),
        campaigns: new CampaignAdmin(repos.campaigns, jobs, mailer != null && Boolean(env.MAIL_FROM), audit),
        sendCampaignEmail: new SendCampaignEmailUseCase(repos.campaigns, mailer, env.PUBLIC_BASE_URL, logger),
        campaignTracker,
        /** Télécharge tous les flux de menaces ; une panne d'un flux n'empêche pas les autres. */
        async syncThreatFeeds() {
            const results: Record<string, number | string> = {};
            for (const feed of feeds) {
                try {
                    results[feed.name] = (await feed.sync()).entries;
                } catch (err) {
                    results[feed.name] = err instanceof Error ? err.message : String(err);
                    logger.error({ err, feed: feed.name }, "threat feed sync failed");
                }
            }
            return results;
        },
    };

    return {
        env,
        logger,
        prisma,
        redis,
        bullmq,
        jobs,
        eventBus,
        registry,
        emitter,
        repos,
        auth,
        sessions,
        policies,
        detection,
        clickSpikes: new ClickSpikeAdmin(repos.clickSpikes, audit),
        webhookHealth,
        workspaceWebhooks: new WorkspaceWebhooks(repos.webhookEndpoints, webhookPolicy, emitter, audit),
        reportSchedules: new ReportSchedules(repos.reportSchedules, repos.marketingCampaigns, repos.folders, repos.accounts, audit, mailer != null && Boolean(env.MAIL_FROM)),
        geo,
        qrPlaces: new QrPlaces(repos.qrPlaces),
        linkGroups: new LinkGroups(repos.folders, repos.marketingCampaigns, repos.links, repos.analytics),
        metrics,
        domains,
        scanner,
        protection,
        safeLinks,
        ipPrivacy,
        audit,
        registryMonitor,
        state,
        feeds,
        useCases,
        async close() {
            await bullmq?.close();
            nodemailer?.close();
            await prisma.$disconnect();
            redisSubscriber.disconnect();
            await redis.quit().catch(() => redis.disconnect());
        },
    };
}

export type Container = Awaited<ReturnType<typeof createContainer>>;
