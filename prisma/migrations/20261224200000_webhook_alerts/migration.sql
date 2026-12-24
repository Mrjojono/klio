-- CreateTable
CREATE TABLE "WebhookAlertSettings" (
    "workspaceId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "threshold" INTEGER NOT NULL DEFAULT 5,
    "emailAdmins" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookAlertSettings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "WebhookOutage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "openLinkId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "failedCount" INTEGER NOT NULL,
    "lastStatusCode" INTEGER,
    "lastError" TEXT,

    CONSTRAINT "WebhookOutage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WebhookOutage_openLinkId_key" ON "WebhookOutage"("openLinkId");

-- CreateIndex
CREATE INDEX "WebhookOutage_workspaceId_endedAt_idx" ON "WebhookOutage"("workspaceId", "endedAt");

-- CreateIndex
CREATE INDEX "WebhookOutage_linkId_idx" ON "WebhookOutage"("linkId");

-- CreateIndex
CREATE INDEX "WebhookDelivery_linkId_status_updatedAt_idx" ON "WebhookDelivery"("linkId", "status", "updatedAt");

-- AddForeignKey
ALTER TABLE "WebhookAlertSettings" ADD CONSTRAINT "WebhookAlertSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookOutage" ADD CONSTRAINT "WebhookOutage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookOutage" ADD CONSTRAINT "WebhookOutage_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;

