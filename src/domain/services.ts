import type { GeoSource } from "./geo";
import type { WebhookPayload } from "./entities/WebhookDelivery";
import type { GeoData } from "./repositories";
import type { DeviceType } from "./routing";

export type Logger = {
    info(obj: object | string, msg?: string): void;
    warn(obj: object | string, msg?: string): void;
    error(obj: object | string, msg?: string): void;
};

export type SecurityAlertType =
    | "threat.blocked"
    | "threat.bypassed"
    | "link.blocked"
    | "link.click_spike"
    | "webhook.failing"
    | "abuse.reported"
    | "campaign.reported"
    | "registry.unknown_root"
    | "registry.foreign_anchorer"
    | "registry.roles_changed"
    | "registry.anchorer_revoked";

export type SignedPayload = { id: string; type: string; createdAt: string; data: Record<string, unknown> };

export type JobMap = {
    "click.process": { clickId: string; ip: string | null };
    "webhook.deliver": { deliveryId: string };
    "anchor.run": { trigger: "manual" | "schedule" };
    "link.scan": { linkId: string; reason: string };
    "security.alert": SignedPayload & { type: SecurityAlertType };
    "feeds.sync": { trigger: "manual" | "schedule" };
    /** Message brut (octets en latin1) transféré au vérificateur. */
    "mail.check": { raw: string };
    "campaign.send": { targetId: string };
    "registry.watch": { trigger: "manual" | "schedule" };
};
export type JobName = keyof JobMap;

export interface IJobQueue {
    enqueue<K extends JobName>(name: K, payload: JobMap[K]): Promise<void>;
}

export interface IGeoLocator {
    lookup(ip: string): Promise<GeoData | null>;
    /** Lookup local et instantané (MaxMind) ; null si le fournisseur ne le permet pas. */
    lookupSync(ip: string): GeoData | null;
    /** Bases consultées, à créditer dans la console. */
    readonly sources: GeoSource[];
}

export type ParsedUserAgent = {
    browser: string | null;
    /** Version majeure (ex. « 131 ») : suffisante pour l'analyse, moins identifiante. */
    browserVersion: string | null;
    os: string | null;
    osVersion: string | null;
    /** Fabricant et modèle quand l'agent les donne (ex. « Apple iPhone »). */
    deviceModel: string | null;
    /** Clé normalisée pour le routage (ios, android, windows, macos, linux…). */
    osKey: string | null;
    device: DeviceType;
    isBot: boolean;
};

export interface IUserAgentParser {
    parse(userAgent: string): ParsedUserAgent;
}

/** Une source de renseignement sur les menaces (flux, API). */
export type ThreatMatch = { source: string; code: string; detail?: string; critical: boolean; score: number };

export interface IThreatSource {
    readonly name: string;
    /** Lève une erreur si la source est injoignable (l'analyse sera marquée incomplète). */
    check(urls: string[]): Promise<ThreatMatch[]>;
}

/** Source alimentée par un téléchargement périodique. */
export interface ISyncableThreatSource extends IThreatSource {
    sync(): Promise<{ entries: number }>;
}

export interface IDomainAgeLookup {
    /** Date d'enregistrement du domaine, null si inconnue. */
    registeredAt(domain: string): Promise<Date | null>;
}

export type RedirectChain = {
    hops: { url: string; status: number | null }[];
    finalUrl: string;
    /** La chaîne mène au réseau interne : non suivie. */
    internal: boolean;
    error: string | null;
};

export interface IRedirectResolver {
    resolve(url: string, options: { maxHops: number; timeoutMs: number }): Promise<RedirectChain>;
}

export interface IScreenshotter {
    capture(url: string): Promise<Uint8Array | null>;
}

export type MailMessage = {
    to: string;
    from: string;
    subject: string;
    text: string;
    html?: string;
    headers?: Record<string, string>;
    inReplyTo?: string;
    attachments?: { filename: string; content: Uint8Array; contentType: string }[];
};

export interface IMailer {
    send(message: MailMessage): Promise<void>;
}

export interface IWebhookUrlPolicy {
    /** Lève BusinessRuleError si l'URL vise un réseau privé (protection SSRF). */
    assertAllowed(url: string): Promise<void>;
}

export interface IWebhookTransport {
    send(input: { url: string; secret: string; payload: WebhookPayload | SignedPayload }): Promise<{ statusCode: number }>;
}

export interface IPasswordHasher {
    hash(password: string): Promise<string>;
    verify(password: string, hash: string): Promise<boolean>;
}

export interface IIpPrivacy {
    hash(ip: string): string;
    /** Valeur à stocker selon la politique IP_STORAGE. */
    toStored(ip: string): string | null;
}

export type ClickRealtimeEvent = {
    type: "click";
    /** Filtre du flux SSE : chaque workspace ne voit que ses clics. */
    workspaceId: string;
    linkId: string;
    code: string;
    /** Position approchée du clic, pour la carte en direct. */
    position: { latitude: number; longitude: number } | null;
    click: Record<string, unknown>;
};

export interface IEventBus {
    publish(channel: string, event: ClickRealtimeEvent): Promise<void>;
    subscribe(channel: string, handler: (event: ClickRealtimeEvent) => void): Promise<() => Promise<void>>;
}

export type AnchorReceipt = { blockNumber: bigint; anchoredAt: Date };

export type RegistryEvent = { blockNumber: bigint; txHash: string; logIndex: number } & (
    | { type: "RootAnchored"; root: `0x${string}`; index: bigint; anchorer: string; leafCount: bigint; timestamp: bigint }
    | { type: "AnchorerUpdated"; account: string; enabled: boolean }
    | { type: "OwnershipTransferStarted"; previousOwner: string; newOwner: string }
    | { type: "OwnershipTransferred"; previousOwner: string; newOwner: string }
);

export type RegistryRoles = { owner: string; pendingOwner: string | null; anchorer: string; anchorerEnabled: boolean };

/** Lecture seule du contrat, pour la surveillance. */
export interface IRegistryMonitor {
    readonly chainId: number;
    readonly contractAddress: string;
    /** Adresse avec laquelle ce serveur ancre (clé locale ou signataire distant). */
    readonly anchorerAddress: string;
    latestBlock(): Promise<bigint>;
    events(fromBlock: bigint, toBlock: bigint): Promise<RegistryEvent[]>;
    roles(): Promise<RegistryRoles>;
}

/** Petit stockage clé/valeur durable (curseurs, drapeaux). */
export interface IStateStore {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
}

export interface IAnchorRegistry {
    readonly chainId: number;
    readonly contractAddress: string;
    readonly explorerTxUrl: ((txHash: string) => string) | null;
    anchorRoot(root: `0x${string}`, leafCount: number): Promise<{ txHash: `0x${string}` }>;
    waitForReceipt(txHash: `0x${string}`): Promise<AnchorReceipt>;
    anchoredAt(root: `0x${string}`): Promise<Date | null>;
    verifyLeaf(root: `0x${string}`, leaf: `0x${string}`, proof: `0x${string}`[]): Promise<boolean>;
}

/** Résolution DNS des enregistrements TXT (preuve de propriété d'un domaine, ADR-008). */
/** État d'un domaine chez l'hébergeur qui termine le HTTPS (certificat). */
export type HostingState = { status: "attached" | "pending" | "error"; error: string | null };

/**
 * Hébergeur qui sert les domaines personnalisés en HTTPS (Render). attach est idempotent ;
 * detach ignore un domaine absent.
 */
export interface IDomainHosting {
    attach(hostname: string): Promise<HostingState>;
    detach(hostname: string): Promise<void>;
}

export interface IDnsTxtResolver {
    /** Chaînes TXT de `name` ; tableau vide si le nom n'existe pas. */
    resolveTxt(name: string): Promise<string[]>;
}
