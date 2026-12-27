-- AlterTable
ALTER TABLE "ClickEvent" ADD COLUMN     "cityRisk" TEXT,
ADD COLUMN     "geoGuesses" JSONB;

-- AlterTable
ALTER TABLE "Link" ADD COLUMN     "qrPlaceId" TEXT;

-- CreateTable
CREATE TABLE "QrPlace" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QrPlace_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QrPlace_workspaceId_createdAt_idx" ON "QrPlace"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "QrPlace_workspaceId_name_key" ON "QrPlace"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "Link_qrPlaceId_idx" ON "Link"("qrPlaceId");

-- AddForeignKey
ALTER TABLE "Link" ADD CONSTRAINT "Link_qrPlaceId_fkey" FOREIGN KEY ("qrPlaceId") REFERENCES "QrPlace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QrPlace" ADD CONSTRAINT "QrPlace_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- « Accra (Osu Klottey) » → « Accra » : le quartier ajouté par DB-IP n'est pas une ville.
UPDATE "ClickEvent" SET "city" = regexp_replace("city", '\s*\([^()]*\)\s*$', '') WHERE "city" ~ '^[^(].*\([^()]*\)\s*$';

-- Mêmes noms dans les agrégats quotidiens : on additionne les lignes qui se rejoignent.
WITH moved AS (
    DELETE FROM "ClickDailyDimension" WHERE "dimension" = 'city' AND "value" ~ '^[^(].*\([^()]*\)\s*$' RETURNING *
)
INSERT INTO "ClickDailyDimension" ("day", "linkId", "workspaceId", "dimension", "value", "clicks", "humanClicks")
SELECT "day", "linkId", MIN("workspaceId"), "dimension", regexp_replace("value", '\s*\([^()]*\)\s*$', ''), SUM("clicks")::int, SUM("humanClicks")::int
FROM moved GROUP BY 1, 2, 4, 5
ON CONFLICT ("day", "linkId", "dimension", "value") DO UPDATE
SET "clicks" = "ClickDailyDimension"."clicks" + EXCLUDED."clicks", "humanClicks" = "ClickDailyDimension"."humanClicks" + EXCLUDED."humanClicks";

-- CASE : seules les valeurs de lieu en JSON sont lues comme du JSON (« unknown » n'en est pas).
WITH moved AS (
    DELETE FROM "ClickDailyDimension"
    WHERE CASE WHEN "dimension" = 'place' AND "value" LIKE '[%' THEN "value"::jsonb->>4 END ~ '^[^(].*\([^()]*\)\s*$' RETURNING *
)
INSERT INTO "ClickDailyDimension" ("day", "linkId", "workspaceId", "dimension", "value", "clicks", "humanClicks")
SELECT "day", "linkId", MIN("workspaceId"), "dimension",
       jsonb_set("value"::jsonb, '{4}', to_jsonb(regexp_replace("value"::jsonb->>4, '\s*\([^()]*\)\s*$', '')))::text,
       SUM("clicks")::int, SUM("humanClicks")::int
FROM moved GROUP BY 1, 2, 4, 5
ON CONFLICT ("day", "linkId", "dimension", "value") DO UPDATE
SET "clicks" = "ClickDailyDimension"."clicks" + EXCLUDED."clicks", "humanClicks" = "ClickDailyDimension"."humanClicks" + EXCLUDED."humanClicks";

-- Nouvelle dimension des agrégats : inconnue pour les clics déjà enregistrés.
INSERT INTO "ClickDailyDimension" ("day", "linkId", "workspaceId", "dimension", "value", "clicks", "humanClicks")
SELECT "day", "linkId", "workspaceId", 'cityRisk', 'unknown', "clicks", "humanClicks" FROM "ClickDaily"
ON CONFLICT DO NOTHING;
