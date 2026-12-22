-- CreateTable
CREATE TABLE "ClickAlertSettings" (
    "workspaceId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "factor" INTEGER NOT NULL DEFAULT 10,
    "minClicks" INTEGER NOT NULL DEFAULT 100,
    "emailAdmins" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClickAlertSettings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "ClickSpike" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "openLinkId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "peakClicks" INTEGER NOT NULL,
    "peakBotClicks" INTEGER NOT NULL,
    "usualClicks" DOUBLE PRECISION NOT NULL,
    "topCountry" TEXT,
    "topReferer" TEXT,
    "topNetwork" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewedByUserId" TEXT,

    CONSTRAINT "ClickSpike_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClickSpike_openLinkId_key" ON "ClickSpike"("openLinkId");

-- CreateIndex
CREATE INDEX "ClickSpike_workspaceId_startedAt_idx" ON "ClickSpike"("workspaceId", "startedAt");

-- CreateIndex
CREATE INDEX "ClickSpike_linkId_idx" ON "ClickSpike"("linkId");

-- AddForeignKey
ALTER TABLE "ClickAlertSettings" ADD CONSTRAINT "ClickAlertSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClickSpike" ADD CONSTRAINT "ClickSpike_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClickSpike" ADD CONSTRAINT "ClickSpike_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Réglages de départ pour chaque workspace, existant ou futur (valeurs : DEFAULT des colonnes).
INSERT INTO "ClickAlertSettings" ("workspaceId") SELECT "id" FROM "Workspace";

CREATE FUNCTION "workspace_click_alerts"() RETURNS trigger AS $$
BEGIN
    INSERT INTO "ClickAlertSettings" ("workspaceId") VALUES (NEW."id") ON CONFLICT DO NOTHING;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Workspace_click_alerts"
    AFTER INSERT ON "Workspace"
    FOR EACH ROW EXECUTE FUNCTION "workspace_click_alerts"();
