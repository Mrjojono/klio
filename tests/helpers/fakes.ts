import type { UrlAssessor } from "../../src/application/security/UrlScanner";
import type { ClickEvent, NewClickEvent } from "../../src/domain/entities/ClickEvent";
import type { UrlScan } from "../../src/domain/entities/Security";
import type { Verdict } from "../../src/domain/security/risk";
import {
    DEFAULT_WORKSPACE_ID,
    type ApiKey,
    type Invitation,
    type MemberView,
    type Membership,
    type User,
    type Workspace,
    type WorkspaceRole,
    type WorkspaceWithRole,
} from "../../src/domain/entities/Account";
import { Link, LinkStatus, type LinkPatch, type LinkProps } from "../../src/domain/entities/Link";
import { DeliveryStatus, type WebhookDelivery } from "../../src/domain/entities/WebhookDelivery";
import { ConflictError, NotFoundError } from "../../src/domain/errors";
import type {
    CountedClickResult,
    IAccountRepository,
    NewApiKey,
    NewInvitation,
    NewUser,
    ILinkRepository,
    IWebhookRepository,
    NewWebhookDelivery,
} from "../../src/domain/repositories";
import type { IJobQueue, JobMap, JobName, Logger } from "../../src/domain/services";

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

export function makeLink(overrides: Partial<LinkProps> = {}): Link {
    const now = new Date("2026-01-01T00:00:00Z");
    return new Link({
        id: crypto.randomUUID(),
        workspaceId: DEFAULT_WORKSPACE_ID,
        code: "abc12345",
        targetUrl: "https://example.com/",
        title: null,
        description: null,
        imageUrl: null,
        tags: [],
        passwordHash: null,
        routing: null,
        trackConversions: false,
        publicStats: false,
        securityMode: null,
        domainHost: null,
        folderId: null,
        qrPlaceId: null,
        expiresAt: null,
        maxClicks: null,
        clickCount: 0,
        status: LinkStatus.ACTIVE,
        webhookUrl: null,
        webhookSecret: null,
        blockedReason: null,
        blockedAt: null,
        lastScanAt: null,
        riskScore: null,
        createdAt: now,
        updatedAt: now,
        ...overrides,
    });
}

export class InMemoryLinks implements ILinkRepository {
    readonly byId = new Map<string, Link>();
    /** Codes qui provoquent une collision au prochain create (simulation). */
    collisions = 0;

    constructor(links: Link[] = []) {
        for (const l of links) this.byId.set(l.id, l);
    }
    async create(link: Link) {
        if (this.collisions > 0) {
            this.collisions--;
            throw new ConflictError("CODE_TAKEN", "taken");
        }
        if ([...this.byId.values()].some((l) => l.code === link.code)) throw new ConflictError("CODE_TAKEN", "taken");
        this.byId.set(link.id, link);
        return link;
    }
    async findById(id: string) {
        return this.byId.get(id) ?? null;
    }
    async findByCode(code: string) {
        return [...this.byId.values()].find((l) => l.code === code) ?? null;
    }
    async update(link: Link, patch: LinkPatch) {
        const current = this.byId.get(link.id);
        if (!current) throw new NotFoundError("Link");
        if (patch.status !== undefined && current.status !== link.status) throw new ConflictError("LINK_CHANGED", "changed");
        const updated = current.with(patch);
        this.byId.set(link.id, updated);
        return updated;
    }
    async delete(id: string) {
        this.byId.delete(id);
    }
    async isInGroups(id: string, { folderId }: { folderId?: string }) {
        const link = this.byId.get(id);
        return Boolean(link) && (!folderId || link!.folderId === folderId);
    }
    async list() {
        return { items: [...this.byId.values()], nextCursor: null };
    }
    async transitionStatus(id: string, from: LinkStatus, to: LinkStatus) {
        const link = this.byId.get(id);
        if (!link || link.status !== from) return false;
        this.byId.set(id, link.with({ status: to }));
        return true;
    }
    async findExpiredActive(now: Date) {
        return [...this.byId.values()].filter((l) => l.status === LinkStatus.ACTIVE && l.isExpiredAt(now));
    }
    async block(id: string, reason: string, at: Date) {
        const link = this.byId.get(id);
        if (!link || link.status !== LinkStatus.ACTIVE) return false;
        this.byId.set(id, link.with({ status: LinkStatus.BLOCKED, blockedReason: reason, blockedAt: at }));
        return true;
    }
    async markScanned(id: string, riskScore: number, at: Date) {
        const link = this.byId.get(id);
        if (link) this.byId.set(id, new Link({ ...link.toProps(), riskScore, lastScanAt: at }));
    }
    async findDueForRescan(before: Date) {
        return [...this.byId.values()].filter(
            (l) => l.status === LinkStatus.ACTIVE && (l.lastScanAt == null || l.lastScanAt < before),
        );
    }
}

export function makeScan(url: string, verdict: Verdict = "ALLOW", score = 0, overrides: Partial<UrlScan> = {}): UrlScan {
    return {
        id: crypto.randomUUID(),
        url,
        urlHash: "h",
        finalUrl: url,
        chain: [{ url, status: 200 }],
        signals: score ? [{ source: "test", code: "test_signal", score, detail: "signal de test" }] : [],
        score,
        verdict,
        incomplete: [],
        trigger: "click",
        durationMs: 1,
        hasScreenshot: false,
        createdAt: new Date(),
        ...overrides,
    };
}

/** Analyseur factice : verdict par URL (préfixe), ALLOW sinon. */
export class FakeScanner implements UrlAssessor {
    readonly calls: { url: string; trigger: string }[] = [];
    constructor(private readonly verdicts: Record<string, [Verdict, number]> = {}) {}
    async scan(url: string, options: { trigger: string }) {
        this.calls.push({ url, trigger: options.trigger });
        const hit = Object.entries(this.verdicts).find(([prefix]) => url.startsWith(prefix));
        return makeScan(url, hit?.[1][0] ?? "ALLOW", hit?.[1][1] ?? 0);
    }
}

/** Implémente seulement ce dont la redirection a besoin. */
export class InMemoryClicks {
    readonly clicks: ClickEvent[] = [];
    constructor(private readonly links: InMemoryLinks) {}

    async create(click: NewClickEvent) {
        const full = { ...click, enrichedAt: null, anchorId: null, leafIndex: null, leafHash: null };
        this.clicks.push(full);
        return full;
    }
    async recordCounted(click: NewClickEvent, now: Date): Promise<CountedClickResult> {
        const link = this.links.byId.get(click.linkId)!;
        if (link.unavailableReason(now)) return { accepted: false };
        const updated = new Link({ ...link.toProps(), clickCount: link.clickCount + 1 });
        this.links.byId.set(link.id, updated);
        await this.create(click);
        return { accepted: true, clickCount: updated.clickCount, maxClicks: updated.maxClicks };
    }
}

export class RecordingJobs implements IJobQueue {
    readonly jobs: { name: JobName; payload: unknown }[] = [];
    async enqueue<K extends JobName>(name: K, payload: JobMap[K]) {
        this.jobs.push({ name, payload });
    }
}

export class InMemoryWebhooks implements IWebhookRepository {
    readonly rows = new Map<string, WebhookDelivery>();
    async create(d: NewWebhookDelivery) {
        const row: WebhookDelivery = {
            ...d,
            endpointId: d.endpointId ?? null,
            status: DeliveryStatus.PENDING,
            attempts: 0,
            lastStatusCode: null,
            lastError: null,
            deliveredAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        };
        this.rows.set(d.id, row);
        return row;
    }
    async findById(id: string) {
        return this.rows.get(id) ?? null;
    }
    async recordAttempt(id: string, data: Partial<WebhookDelivery>) {
        this.rows.set(id, { ...this.rows.get(id)!, ...data });
    }
    async resetForRedelivery(id: string) {
        this.rows.set(id, { ...this.rows.get(id)!, status: DeliveryStatus.PENDING });
    }
    async list() {
        return { items: [...this.rows.values()], nextCursor: null };
    }
    async statsByLink() {
        return { total: 0, delivered: 0, failed: 0, pending: 0, lastDeliveryAt: null };
    }
    async listByWorkspace() {
        return { items: [...this.rows.values()].map((d) => ({ ...d, linkCode: "", endpointHost: null })), nextCursor: null };
    }
    async reliability(_workspaceId: string, since: Date) {
        return { since, total: 0, delivered: 0, failed: 0, pending: 0, successRate: null, avgAttempts: null, lastFailureAt: null, failingLinks: [] };
    }
    async failedIds(_workspaceId: string, ids: string[] | null, limit: number) {
        return [...this.rows.values()]
            .filter((d) => d.status === DeliveryStatus.FAILED && (!ids || ids.includes(d.id)))
            .slice(0, limit)
            .map((d) => d.id);
    }
}

/** Dépôt de comptes en mémoire : assez pour tester l'authentification et les rôles. */
export class InMemoryAccounts implements IAccountRepository {
    revoked = new Set<string>();
    resets = new Map<string, { userId: string; expiresAt: Date; used: boolean }>();
    async revokeSession(tokenHash: string) {
        this.revoked.add(tokenHash);
    }
    async isSessionRevoked(tokenHash: string) {
        return this.revoked.has(tokenHash);
    }
    async createPasswordReset(userId: string, tokenHash: string, expiresAt: Date) {
        this.resets.set(tokenHash, { userId, expiresAt, used: false });
    }
    async findPasswordResetUser(tokenHash: string, at: Date) {
        const r = this.resets.get(tokenHash);
        return r && !r.used && r.expiresAt > at ? (this.users.get(r.userId) ?? null) : null;
    }
    async consumePasswordReset(tokenHash: string, at: Date) {
        const r = this.resets.get(tokenHash);
        if (!r || r.used || r.expiresAt <= at) return null;
        r.used = true;
        return r.userId;
    }
    users = new Map<string, User>();
    workspaces = new Map<string, Workspace>();
    memberships: Membership[] = [];
    keys: ApiKey[] = [];
    invites: Invitation[] = [];

    constructor() {
        this.workspaces.set(DEFAULT_WORKSPACE_ID, { id: DEFAULT_WORKSPACE_ID, name: "Default", slug: "default", createdAt: new Date() });
    }

    async countUsers() {
        return this.users.size;
    }
    async findUserById(id: string) {
        return this.users.get(id) ?? null;
    }
    async findUserByEmail(email: string) {
        return [...this.users.values()].find((u) => u.email === email.toLowerCase()) ?? null;
    }
    async createUser(u: NewUser) {
        if (await this.findUserByEmail(u.email)) throw new ConflictError("EMAIL_TAKEN", "taken");
        const user: User = { ...u, email: u.email.toLowerCase(), id: crypto.randomUUID(), sessionVersion: 0, createdAt: new Date(), lastLoginAt: null };
        this.users.set(user.id, user);
        return user;
    }
    async updatePassword(userId: string, passwordHash: string) {
        const user = { ...this.users.get(userId)!, passwordHash };
        user.sessionVersion++;
        this.users.set(userId, user);
        return user;
    }
    async touchLogin() {}
    async findWorkspace(ref: string) {
        return [...this.workspaces.values()].find((w) => w.id === ref || w.slug === ref) ?? null;
    }
    async createWorkspace(name: string, ownerUserId: string | null) {
        const ws: Workspace = { id: crypto.randomUUID(), name, slug: `${name.toLowerCase()}-${this.workspaces.size}`, createdAt: new Date() };
        this.workspaces.set(ws.id, ws);
        if (ownerUserId) await this.upsertMembership(ownerUserId, ws.id, "OWNER");
        return ws;
    }
    async renameWorkspace(id: string, name: string) {
        const ws = { ...this.workspaces.get(id)!, name };
        this.workspaces.set(id, ws);
        return ws;
    }
    async deleteWorkspace(id: string) {
        this.workspaces.delete(id);
        this.memberships = this.memberships.filter((m) => m.workspaceId !== id);
    }
    async listWorkspaces() {
        return { items: [...this.workspaces.values()], nextCursor: null };
    }
    async workspacesOf(userId: string): Promise<WorkspaceWithRole[]> {
        return this.memberships.filter((m) => m.userId === userId).map((m) => ({ ...this.workspaces.get(m.workspaceId)!, role: m.role }));
    }
    async findMembership(userId: string, workspaceId: string) {
        return this.memberships.find((m) => m.userId === userId && m.workspaceId === workspaceId) ?? null;
    }
    async listMembers(workspaceId: string): Promise<MemberView[]> {
        return this.memberships
            .filter((m) => m.workspaceId === workspaceId)
            .map((m) => ({ ...m, email: this.users.get(m.userId)!.email, name: this.users.get(m.userId)!.name }));
    }
    async upsertMembership(userId: string, workspaceId: string, role: WorkspaceRole) {
        const existing = await this.findMembership(userId, workspaceId);
        if (existing) {
            existing.role = role;
            return existing;
        }
        const m: Membership = { id: crypto.randomUUID(), userId, workspaceId, role, createdAt: new Date() };
        this.memberships.push(m);
        return m;
    }
    async removeMembership(userId: string, workspaceId: string) {
        this.memberships = this.memberships.filter((m) => !(m.userId === userId && m.workspaceId === workspaceId));
    }
    async countOwners(workspaceId: string) {
        return this.memberships.filter((m) => m.workspaceId === workspaceId && m.role === "OWNER").length;
    }
    async createApiKey(k: NewApiKey) {
        const key: ApiKey = { ...k, id: crypto.randomUUID(), createdAt: new Date(), lastUsedAt: null, revokedAt: null };
        this.keys.push(key);
        return key;
    }
    async findApiKeyByHash(hash: string) {
        return this.keys.find((k) => k.keyHash === hash) ?? null;
    }
    async listApiKeys(workspaceId: string) {
        return this.keys.filter((k) => k.workspaceId === workspaceId);
    }
    async revokeApiKey(id: string, workspaceId: string, at: Date) {
        const key = this.keys.find((k) => k.id === id && k.workspaceId === workspaceId && !k.revokedAt);
        if (key) key.revokedAt = at;
        return Boolean(key);
    }
    async touchApiKey(id: string, at: Date) {
        const key = this.keys.find((k) => k.id === id);
        if (key) key.lastUsedAt = at;
    }
    async createInvitation(i: NewInvitation) {
        const inv: Invitation = { ...i, email: i.email.toLowerCase(), id: crypto.randomUUID(), createdAt: new Date(), acceptedAt: null };
        this.invites.push(inv);
        return inv;
    }
    async findInvitationByHash(hash: string) {
        return this.invites.find((i) => i.tokenHash === hash) ?? null;
    }
    async listInvitations(workspaceId: string) {
        return this.invites.filter((i) => i.workspaceId === workspaceId && !i.acceptedAt);
    }
    async findInvitation(id: string, workspaceId: string) {
        return this.invites.find((i) => i.id === id && i.workspaceId === workspaceId) ?? null;
    }
    async renewInvitation(id: string, workspaceId: string, patch: Pick<Invitation, "tokenHash" | "expiresAt">) {
        const inv = this.invites.find((i) => i.id === id && i.workspaceId === workspaceId && !i.acceptedAt);
        return inv ? Object.assign(inv, patch) : null;
    }
    async deleteInvitation(id: string, workspaceId: string) {
        const before = this.invites.length;
        this.invites = this.invites.filter((i) => !(i.id === id && i.workspaceId === workspaceId));
        return this.invites.length < before;
    }
    async acceptInvitation(id: string, at: Date) {
        const inv = this.invites.find((i) => i.id === id && !i.acceptedAt);
        if (inv) inv.acceptedAt = at;
        return Boolean(inv);
    }
}
