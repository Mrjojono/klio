-- AlterTable
ALTER TABLE "ClickEvent" ADD COLUMN     "workspaceId" TEXT;

-- AlterTable
ALTER TABLE "Link" ADD COLUMN     "folderId" TEXT;

-- CreateTable
CREATE TABLE "LinkFolder" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LinkFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingCampaign" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketingCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingCampaignLink" (
    "campaignId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketingCampaignLink_pkey" PRIMARY KEY ("campaignId","linkId")
);

-- CreateTable
CREATE TABLE "ClickDaily" (
    "day" DATE NOT NULL,
    "linkId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clicks" INTEGER NOT NULL,
    "humanClicks" INTEGER NOT NULL,
    "uniqueVisitors" INTEGER NOT NULL,
    "humanUniqueVisitors" INTEGER NOT NULL,

    CONSTRAINT "ClickDaily_pkey" PRIMARY KEY ("day","linkId")
);

-- CreateTable
CREATE TABLE "ClickDailyDimension" (
    "day" DATE NOT NULL,
    "linkId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "clicks" INTEGER NOT NULL,
    "humanClicks" INTEGER NOT NULL,

    CONSTRAINT "ClickDailyDimension_pkey" PRIMARY KEY ("day","linkId","dimension","value")
);

-- CreateIndex
CREATE UNIQUE INDEX "LinkFolder_workspaceId_name_key" ON "LinkFolder"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "MarketingCampaign_workspaceId_createdAt_idx" ON "MarketingCampaign"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketingCampaign_workspaceId_name_key" ON "MarketingCampaign"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "MarketingCampaignLink_linkId_idx" ON "MarketingCampaignLink"("linkId");

-- CreateIndex
CREATE INDEX "ClickDaily_workspaceId_day_idx" ON "ClickDaily"("workspaceId", "day");

-- CreateIndex
CREATE INDEX "ClickDaily_linkId_day_idx" ON "ClickDaily"("linkId", "day");

-- CreateIndex
CREATE INDEX "ClickDailyDimension_workspaceId_dimension_day_idx" ON "ClickDailyDimension"("workspaceId", "dimension", "day");

-- CreateIndex
CREATE INDEX "ClickDailyDimension_linkId_dimension_day_idx" ON "ClickDailyDimension"("linkId", "dimension", "day");

-- CreateIndex
CREATE INDEX "ClickEvent_workspaceId_clickedAt_idx" ON "ClickEvent"("workspaceId", "clickedAt");

-- CreateIndex
CREATE INDEX "Link_workspaceId_folderId_idx" ON "Link"("workspaceId", "folderId");

-- AddForeignKey
ALTER TABLE "Link" ADD CONSTRAINT "Link_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "LinkFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkFolder" ADD CONSTRAINT "LinkFolder_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingCampaign" ADD CONSTRAINT "MarketingCampaign_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingCampaignLink" ADD CONSTRAINT "MarketingCampaignLink_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "MarketingCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingCampaignLink" ADD CONSTRAINT "MarketingCampaignLink_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClickDaily" ADD CONSTRAINT "ClickDaily_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClickDailyDimension" ADD CONSTRAINT "ClickDailyDimension_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Workspace des clics : rempli à l'insertion par un trigger (le code n'a pas à le fournir),
-- et rattrapé pour les clics existants.
CREATE OR REPLACE FUNCTION "click_event_set_workspace"() RETURNS trigger AS $$
BEGIN
    IF NEW."workspaceId" IS NULL THEN
        SELECT "workspaceId" INTO NEW."workspaceId" FROM "Link" WHERE "id" = NEW."linkId";
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ClickEvent_set_workspace"
    BEFORE INSERT ON "ClickEvent"
    FOR EACH ROW EXECUTE FUNCTION "click_event_set_workspace"();

UPDATE "ClickEvent" c SET "workspaceId" = l."workspaceId" FROM "Link" l WHERE l."id" = c."linkId" AND c."workspaceId" IS NULL;

-- Agrégats quotidiens de l'historique existant (le worker tient ensuite les jours récents à jour).
INSERT INTO "ClickDaily" ("day", "linkId", "workspaceId", "clicks", "humanClicks", "uniqueVisitors", "humanUniqueVisitors")
SELECT ("clickedAt" AT TIME ZONE 'UTC')::date, "linkId", MIN("workspaceId"),
       COUNT(*)::int,
       COUNT(*) FILTER (WHERE NOT "isBot")::int,
       COUNT(DISTINCT "ipHash")::int,
       COUNT(DISTINCT "ipHash") FILTER (WHERE NOT "isBot")::int
FROM "ClickEvent" WHERE "workspaceId" IS NOT NULL
GROUP BY 1, 2;

INSERT INTO "ClickDailyDimension" ("day", "linkId", "workspaceId", "dimension", "value", "clicks", "humanClicks")
SELECT ("clickedAt" AT TIME ZONE 'UTC')::date, c."linkId", MIN(c."workspaceId"), d.dimension, COALESCE(d.value, 'unknown'),
       COUNT(*)::int, COUNT(*) FILTER (WHERE NOT c."isBot")::int
FROM "ClickEvent" c
CROSS JOIN LATERAL (VALUES
    ('country', c."country"), ('city', c."city"), ('region', c."region"), ('browser', c."browser"),
    ('os', c."os"), ('device', c."device"), ('refererHost', c."refererHost"), ('variant', c."variant"),
    ('language', c."language"), ('asOrg', c."asOrg"), ('network', c."network"), ('utmSource', c."utmSource")
) AS d(dimension, value)
WHERE c."workspaceId" IS NOT NULL
GROUP BY 1, 2, 4, 5;
