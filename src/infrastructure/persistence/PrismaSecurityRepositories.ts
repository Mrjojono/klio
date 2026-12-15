import { Prisma, type PrismaClient } from "@prisma/client";
import type {
    AbuseReason,
    AbuseReport,
    AbuseStatus,
    ChainHop,
    ScanTrigger,
    SecurityActionType,
    SecurityEvent,
    UrlScan,
} from "../../domain/entities/Security";
import type {
    IAbuseReportRepository,
    IScanRepository,
    ISecurityEventRepository,
    NewAbuseReport,
    NewSecurityEvent,
    NewUrlScan,
    Page,
    PageQuery,
    SecuritySummary,
    WorkspaceFilter,
} from "../../domain/repositories";
import type { Signal, Verdict } from "../../domain/security/risk";
import { paginate } from "./mappers";

const scanInclude = { screenshot: { select: { scanId: true } } } as const;
type ScanRow = Prisma.UrlScanGetPayload<{ include: typeof scanInclude }>;

function toScan(row: ScanRow): UrlScan {
    return {
        id: row.id,
        url: row.url,
        urlHash: row.urlHash,
        finalUrl: row.finalUrl,
        chain: row.chain as unknown as ChainHop[],
        signals: row.signals as unknown as Signal[],
        score: row.score,
        verdict: row.verdict as Verdict,
        incomplete: row.incomplete,
        trigger: row.trigger as ScanTrigger,
        durationMs: row.durationMs,
        hasScreenshot: row.screenshot != null,
        createdAt: row.createdAt,
    };
}

export class PrismaScanRepository implements IScanRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(scan: NewUrlScan, screenshot: Uint8Array | null): Promise<UrlScan> {
        const row = await this.prisma.urlScan.create({
            data: {
                ...scan,
                chain: scan.chain as unknown as Prisma.InputJsonValue,
                signals: scan.signals as unknown as Prisma.InputJsonValue,
                ...(screenshot ? { screenshot: { create: { png: Buffer.from(screenshot) } } } : {}),
            },
            include: scanInclude,
        });
        return toScan(row);
    }

    async findLatest(urlHash: string, since: Date): Promise<UrlScan | null> {
        const row = await this.prisma.urlScan.findFirst({
            where: { urlHash, createdAt: { gte: since } },
            orderBy: { createdAt: "desc" },
            include: scanInclude,
        });
        return row ? toScan(row) : null;
    }

    async findById(id: string): Promise<UrlScan | null> {
        const row = await this.prisma.urlScan.findUnique({ where: { id }, include: scanInclude });
        return row ? toScan(row) : null;
    }

    async findScreenshot(id: string): Promise<Uint8Array | null> {
        const row = await this.prisma.scanScreenshot.findUnique({ where: { scanId: id } });
        return row ? new Uint8Array(row.png) : null;
    }
}

/**
 * Événements d'un workspace (par le lien). Les événements sans lien (liens protégés d'e-mail)
 * relèvent de la plateforme : visibles du super-admin seulement.
 */
function eventScope(f: WorkspaceFilter) {
    return { OR: [{ link: { workspaceId: f.workspaceId } }, ...(f.includePlatform ? [{ linkId: null }] : [])] };
}

export class PrismaSecurityEventRepository implements ISecurityEventRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(event: NewSecurityEvent): Promise<SecurityEvent> {
        const row = await this.prisma.securityEvent.create({ data: event });
        return { ...row, source: row.source as SecurityEvent["source"], action: row.action as SecurityActionType };
    }

    async list(query: PageQuery & WorkspaceFilter & { action?: SecurityActionType; linkId?: string }): Promise<Page<SecurityEvent>> {
        const rows = await this.prisma.securityEvent.findMany({
            where: { action: query.action, linkId: query.linkId, ...eventScope(query) },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return {
            items: page.items.map((r) => ({ ...r, source: r.source as SecurityEvent["source"], action: r.action as SecurityActionType })),
            nextCursor: page.nextCursor,
        };
    }

    async summary(since: Date, scope: WorkspaceFilter): Promise<SecuritySummary> {
        const [byAction, hosts] = await Promise.all([
            this.prisma.securityEvent.groupBy({ by: ["action"], where: { createdAt: { gte: since }, ...eventScope(scope) }, _count: { _all: true } }),
            this.prisma.securityEvent.groupBy({
                by: ["host"],
                where: { createdAt: { gte: since }, action: "BLOCKED", ...eventScope(scope) },
                _count: { _all: true },
                orderBy: { _count: { host: "desc" } },
                take: 10,
            }),
        ]);
        const counts: Record<SecurityActionType, number> = { ALLOWED: 0, WARNED: 0, BYPASSED: 0, BLOCKED: 0, MONITORED: 0 };
        for (const row of byAction) counts[row.action as SecurityActionType] = row._count._all;
        return { since, byAction: counts, topBlockedHosts: hosts.map((h) => ({ host: h.host, count: h._count._all })) };
    }
}

function toReport(row: Prisma.AbuseReportGetPayload<object>): AbuseReport {
    return { ...row, reason: row.reason as AbuseReason, status: row.status as AbuseStatus };
}

export class PrismaAbuseReportRepository implements IAbuseReportRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async create(report: NewAbuseReport): Promise<{ report: AbuseReport; created: boolean }> {
        try {
            return { report: toReport(await this.prisma.abuseReport.create({ data: report })), created: true };
        } catch (err) {
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
                const existing = await this.prisma.abuseReport.findUniqueOrThrow({
                    where: { linkId_ipHash: { linkId: report.linkId, ipHash: report.ipHash } },
                });
                return { report: toReport(existing), created: false };
            }
            throw err;
        }
    }

    async findById(id: string): Promise<AbuseReport | null> {
        const row = await this.prisma.abuseReport.findUnique({ where: { id } });
        return row ? toReport(row) : null;
    }

    countOpen(linkId: string): Promise<number> {
        return this.prisma.abuseReport.count({ where: { linkId, status: "OPEN" } });
    }

    async list(query: PageQuery & { status?: AbuseStatus; linkId?: string; workspaceId: string }): Promise<Page<AbuseReport>> {
        const rows = await this.prisma.abuseReport.findMany({
            where: { status: query.status, linkId: query.linkId, link: { workspaceId: query.workspaceId } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = paginate(rows, query.limit);
        return { items: page.items.map(toReport), nextCursor: page.nextCursor };
    }

    async resolveOpenForLink(linkId: string, status: Exclude<AbuseStatus, "OPEN">, resolution: string, at: Date): Promise<number> {
        const { count } = await this.prisma.abuseReport.updateMany({
            where: { linkId, status: "OPEN" },
            data: { status, resolution, resolvedAt: at },
        });
        return count;
    }

    async resolve(id: string, status: Exclude<AbuseStatus, "OPEN">, resolution: string, at: Date): Promise<void> {
        await this.prisma.abuseReport.updateMany({ where: { id, status: "OPEN" }, data: { status, resolution, resolvedAt: at } });
    }
}
