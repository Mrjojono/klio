export const AUDIT_KINDS = [
    "scan.completed",
    "security.decision",
    "link.blocked",
    "link.unblocked",
    "link.created",
    "link.updated",
    "link.deleted",
    "abuse.reported",
    "abuse.resolved",
    "campaign.launched",
    "campaign.ended",
    "registry.alert",
    "policy.changed",
    "detection.changed",
    "alerts.changed",
    "report.changed",
    "webhook.changed",
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export type AuditSubjectType = "scan" | "security_event" | "link" | "abuse_report" | "campaign" | "registry" | "workspace" | "platform";

export type AuditEntry = {
    id: string;
    workspaceId: string | null;
    kind: AuditKind;
    subjectType: AuditSubjectType;
    subjectId: string;
    occurredAt: Date;
    payload: Record<string, unknown>;
    payloadDigest: string;
    anchorId: string | null;
    leafIndex: number | null;
    leafHash: string | null;
    createdAt: Date;
};
