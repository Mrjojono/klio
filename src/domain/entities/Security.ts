import type { Signal, Verdict } from "../security/risk";

export type ChainHop = { url: string; status: number | null };

export type ScanTrigger = "click" | "link" | "check" | "rescan" | "mail" | "safelink";

export type UrlScan = {
    id: string;
    url: string;
    urlHash: string;
    finalUrl: string | null;
    chain: ChainHop[];
    signals: Signal[];
    score: number;
    verdict: Verdict;
    incomplete: string[];
    trigger: ScanTrigger;
    durationMs: number;
    hasScreenshot: boolean;
    createdAt: Date;
};

/** MONITORED : verdict défavorable en mode MONITOR, visiteur non arrêté. */
export type SecurityActionType = "ALLOWED" | "WARNED" | "BYPASSED" | "BLOCKED" | "MONITORED";

export type SecurityEvent = {
    id: string;
    source: "link" | "safelink";
    linkId: string | null;
    url: string;
    host: string;
    action: SecurityActionType;
    score: number;
    scanId: string | null;
    ipHash: string | null;
    userAgent: string | null;
    createdAt: Date;
};

export const ABUSE_REASONS = ["phishing", "malware", "spam", "scam", "other"] as const;
export type AbuseReason = (typeof ABUSE_REASONS)[number];
export type AbuseStatus = "OPEN" | "DISMISSED" | "ACTIONED";

export type AbuseReport = {
    id: string;
    linkId: string;
    reason: AbuseReason;
    details: string | null;
    contact: string | null;
    ipHash: string;
    status: AbuseStatus;
    resolution: string | null;
    createdAt: Date;
    resolvedAt: Date | null;
};

export type CampaignStatus = "DRAFT" | "RUNNING" | "ENDED";

export type PhishingCampaign = {
    id: string;
    workspaceId: string;
    name: string;
    status: CampaignStatus;
    subject: string;
    fromName: string;
    fromEmail: string;
    html: string;
    text: string | null;
    trainingUrl: string | null;
    anonymized: boolean;
    authorizedBy: string;
    employeesInformedAt: Date;
    createdAt: Date;
    launchedAt: Date | null;
    endedAt: Date | null;
};

export type CampaignTarget = {
    id: string;
    campaignId: string;
    email: string;
    firstName: string | null;
    department: string | null;
    token: string;
    sentAt: Date | null;
    sendError: string | null;
    openedAt: Date | null;
    clickedAt: Date | null;
    clickCount: number;
    reportedAt: Date | null;
    createdAt: Date;
};

export type CampaignCounts = { targets: number; sent: number; opened: number; clicked: number; reported: number };

export type CampaignStats = CampaignCounts & {
    byDepartment: (CampaignCounts & { department: string | null })[];
};
