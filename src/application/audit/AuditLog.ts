import { randomUUID } from "node:crypto";
import type { AuditEntry, AuditKind, AuditSubjectType } from "../../domain/entities/Audit";
import type { IAuditRepository } from "../../domain/repositories";
import type { Logger } from "../../domain/services";
import { canonicalJson, payloadDigest } from "../../shared/auditLeaf";

/**
 * Journal d'audit des décisions de sécurité. Chaque entrée est ancrée au lot suivant :
 * une fois la racine sur la chaîne, ni l'entrée ni son contenu ne peuvent être modifiés
 * ou supprimés sans que la preuve échoue.
 *
 * N'y mettre que ce qui sert à prouver une décision : pas d'IP, pas de nom, pas de
 * contenu d'e-mail. La chaîne ne reçoit que la racine, mais le journal est conservé.
 */
export class AuditLog {
    constructor(
        private readonly repo: IAuditRepository,
        private readonly logger: Logger,
    ) {}

    /** Ne lève jamais : un échec d'écriture du journal ne doit pas bloquer la décision. */
    async record(
        kind: AuditKind,
        /** workspaceId : null pour la plateforme (contrat, analyses d'URL). Hors empreinte. */
        subject: { type: AuditSubjectType; id: string; workspaceId: string | null },
        payload: Record<string, unknown>,
        occurredAt = new Date(),
    ): Promise<AuditEntry | null> {
        try {
            // Aller-retour JSON : le digest porte sur ce que Postgres stockera réellement.
            const stored = JSON.parse(canonicalJson(payload)) as Record<string, unknown>;
            return await this.repo.append({
                id: randomUUID(),
                workspaceId: subject.workspaceId,
                kind,
                subjectType: subject.type,
                subjectId: subject.id,
                occurredAt,
                payload: stored,
                payloadDigest: payloadDigest(stored),
            });
        } catch (err) {
            this.logger.error({ err, kind, subjectId: subject.id }, "audit entry write failed");
            return null;
        }
    }
}
