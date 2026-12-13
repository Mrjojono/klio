-- AlterTable
ALTER TABLE "Anchor" ADD COLUMN     "auditCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "AuditEntry" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,
    "payloadDigest" TEXT NOT NULL,
    "anchorId" TEXT,
    "leafIndex" INTEGER,
    "leafHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditEntry_subjectType_subjectId_occurredAt_idx" ON "AuditEntry"("subjectType", "subjectId", "occurredAt");

-- CreateIndex
CREATE INDEX "AuditEntry_kind_occurredAt_idx" ON "AuditEntry"("kind", "occurredAt");

-- CreateIndex
CREATE INDEX "AuditEntry_anchorId_occurredAt_idx" ON "AuditEntry"("anchorId", "occurredAt");

-- AddForeignKey
ALTER TABLE "AuditEntry" ADD CONSTRAINT "AuditEntry_anchorId_fkey" FOREIGN KEY ("anchorId") REFERENCES "Anchor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
