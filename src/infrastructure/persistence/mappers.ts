import { type Anchor as PrismaAnchor, type ClickEvent as PrismaClick, type Conversion as PrismaConversion, type Link as PrismaLink, Prisma, type WebhookDelivery as PrismaDelivery } from "@prisma/client";
import { AnchorStatus, type Anchor } from "../../domain/entities/Anchor";
import type { ClickEvent, NetworkType } from "../../domain/entities/ClickEvent";
import { ConversionType, type Conversion } from "../../domain/entities/Conversion";
import { Link, LinkStatus } from "../../domain/entities/Link";
import {
    DeliveryStatus,
    type WebhookDelivery,
    type WebhookEvent,
    type WebhookPayload,
} from "../../domain/entities/WebhookDelivery";
import type { CityRisk, GuessedPositions } from "../../domain/geo";
import type { RoutingConfig } from "../../domain/routing";

export function toLink(row: PrismaLink): Link {
    return new Link({
        id: row.id,
        workspaceId: row.workspaceId,
        code: row.code,
        targetUrl: row.targetUrl,
        title: row.title,
        description: row.description,
        imageUrl: row.imageUrl,
        tags: row.tags,
        passwordHash: row.passwordHash,
        routing: (row.routing as RoutingConfig | null) ?? null,
        trackConversions: row.trackConversions,
        publicStats: row.publicStats,
        securityMode: row.securityMode,
        domainHost: row.domainHost,
        folderId: row.folderId,
        qrPlaceId: row.qrPlaceId,
        expiresAt: row.expiresAt,
        maxClicks: row.maxClicks,
        clickCount: row.clickCount,
        status: row.status as LinkStatus,
        webhookUrl: row.webhookUrl,
        webhookSecret: row.webhookSecret,
        blockedReason: row.blockedReason,
        blockedAt: row.blockedAt,
        lastScanAt: row.lastScanAt,
        riskScore: row.riskScore,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    });
}

export function linkData(link: Link) {
    return {
        targetUrl: link.targetUrl,
        title: link.title,
        description: link.description,
        imageUrl: link.imageUrl,
        tags: link.tags,
        passwordHash: link.passwordHash,
        routing: (link.routing ?? undefined) as Prisma.InputJsonValue | undefined,
        trackConversions: link.trackConversions,
        publicStats: link.publicStats,
        securityMode: link.securityMode,
        domainHost: link.domainHost,
        folderId: link.folderId,
        qrPlaceId: link.qrPlaceId,
        expiresAt: link.expiresAt,
        maxClicks: link.maxClicks,
        status: link.status,
        webhookUrl: link.webhookUrl,
        webhookSecret: link.webhookSecret,
        blockedReason: link.blockedReason,
        blockedAt: link.blockedAt,
    };
}

export function toClick(row: PrismaClick): ClickEvent {
    return {
        ...row,
        network: row.network as NetworkType | null,
        cityRisk: row.cityRisk as CityRisk | null,
        geoGuesses: row.geoGuesses as GuessedPositions | null,
    };
}

export function toDelivery(row: PrismaDelivery): WebhookDelivery {
    return {
        ...row,
        event: row.event as WebhookEvent,
        payload: row.payload as unknown as WebhookPayload,
        status: row.status as DeliveryStatus,
    };
}

export function toConversion(row: PrismaConversion): Conversion {
    return {
        ...row,
        type: row.type as ConversionType,
        metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    };
}

export function toAnchor(row: Omit<PrismaAnchor, "leaves">): Anchor {
    return {
        id: row.id,
        merkleRoot: row.merkleRoot as `0x${string}`,
        leafCount: row.leafCount,
        fromClickedAt: row.fromClickedAt,
        toClickedAt: row.toClickedAt,
        status: row.status as AnchorStatus,
        chainId: row.chainId,
        contractAddress: row.contractAddress,
        txHash: row.txHash,
        blockNumber: row.blockNumber,
        error: row.error,
        createdAt: row.createdAt,
        anchoredAt: row.anchoredAt,
        auditCount: row.auditCount,
    };
}

/** Pagination par curseur sur l'id, triée par date puis id. */
export function paginate<T extends { id: string }>(rows: T[], limit: number) {
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    return { items, nextCursor: hasMore ? items.at(-1)!.id : null };
}

export function isUniqueViolation(err: unknown): boolean {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}
