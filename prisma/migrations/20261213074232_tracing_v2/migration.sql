/*
  Warnings:

  - You are about to drop the column `userId` on the `Link` table. All the data in the column will be lost.
  - You are about to drop the column `nextRetryAt` on the `WebhookDelivery` table. All the data in the column will be lost.
  - You are about to drop the `Task` table. If the table is not empty, all the data it contains will be lost.
  - `event` est ajouté avec la valeur 'click.created' pour les livraisons existantes.

*/
-- CreateEnum
CREATE TYPE "ConversionType" AS ENUM ('LEAD', 'SALE', 'CUSTOM');

-- CreateEnum
CREATE TYPE "AnchorStatus" AS ENUM ('COMMITTED', 'SUBMITTED', 'CONFIRMED');

-- DropForeignKey
ALTER TABLE "WebhookDelivery" DROP CONSTRAINT "WebhookDelivery_clickId_fkey";

-- DropIndex
DROP INDEX "ClickEvent_linkId_idx";

-- DropIndex
DROP INDEX "WebhookDelivery_linkId_idx";

-- AlterTable
ALTER TABLE "ClickEvent" ADD COLUMN     "anchorId" TEXT,
ADD COLUMN     "browser" TEXT,
ADD COLUMN     "countryCode" TEXT,
ADD COLUMN     "destinationUrl" TEXT,
ADD COLUMN     "device" TEXT,
ADD COLUMN     "enrichedAt" TIMESTAMP(3),
ADD COLUMN     "ipHash" TEXT,
ADD COLUMN     "isBot" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "leafHash" TEXT,
ADD COLUMN     "leafIndex" INTEGER,
ADD COLUMN     "os" TEXT,
ADD COLUMN     "refererHost" TEXT,
ADD COLUMN     "variant" TEXT,
ALTER COLUMN "ip" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Link" DROP COLUMN "userId",
ADD COLUMN     "clickCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "imageUrl" TEXT,
ADD COLUMN     "passwordHash" TEXT,
ADD COLUMN     "publicStats" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "routing" JSONB,
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "title" TEXT,
ADD COLUMN     "trackConversions" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "WebhookDelivery" DROP COLUMN "nextRetryAt",
ADD COLUMN     "deliveredAt" TIMESTAMP(3),
ADD COLUMN     "event" TEXT NOT NULL DEFAULT 'click.created',
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "lastStatusCode" INTEGER,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "clickId" DROP NOT NULL;

-- DropTable
DROP TABLE "Task";

-- DropEnum
DROP TYPE "TaskState";

-- CreateTable
CREATE TABLE "Conversion" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "clickId" TEXT NOT NULL,
    "type" "ConversionType" NOT NULL,
    "name" TEXT,
    "amount" INTEGER,
    "currency" TEXT,
    "externalId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Conversion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Anchor" (
    "id" TEXT NOT NULL,
    "merkleRoot" TEXT NOT NULL,
    "leafCount" INTEGER NOT NULL,
    "leaves" TEXT[],
    "fromClickedAt" TIMESTAMP(3) NOT NULL,
    "toClickedAt" TIMESTAMP(3) NOT NULL,
    "status" "AnchorStatus" NOT NULL DEFAULT 'COMMITTED',
    "chainId" INTEGER,
    "contractAddress" TEXT,
    "txHash" TEXT,
    "blockNumber" BIGINT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "anchoredAt" TIMESTAMP(3),

    CONSTRAINT "Anchor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Conversion_linkId_createdAt_idx" ON "Conversion"("linkId", "createdAt");

-- CreateIndex
CREATE INDEX "Conversion_clickId_idx" ON "Conversion"("clickId");

-- CreateIndex
CREATE UNIQUE INDEX "Conversion_linkId_externalId_key" ON "Conversion"("linkId", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "Anchor_merkleRoot_key" ON "Anchor"("merkleRoot");

-- CreateIndex
CREATE INDEX "Anchor_status_idx" ON "Anchor"("status");

-- CreateIndex
CREATE INDEX "Anchor_createdAt_idx" ON "Anchor"("createdAt");

-- CreateIndex
CREATE INDEX "ClickEvent_linkId_clickedAt_idx" ON "ClickEvent"("linkId", "clickedAt");

-- CreateIndex
CREATE INDEX "ClickEvent_anchorId_leafIndex_idx" ON "ClickEvent"("anchorId", "leafIndex");

-- CreateIndex
CREATE INDEX "ClickEvent_enrichedAt_idx" ON "ClickEvent"("enrichedAt");

-- CreateIndex
CREATE INDEX "Link_status_expiresAt_idx" ON "Link"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "Link_createdAt_idx" ON "Link"("createdAt");

-- CreateIndex
CREATE INDEX "WebhookDelivery_linkId_createdAt_idx" ON "WebhookDelivery"("linkId", "createdAt");

-- AddForeignKey
ALTER TABLE "ClickEvent" ADD CONSTRAINT "ClickEvent_anchorId_fkey" FOREIGN KEY ("anchorId") REFERENCES "Anchor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_clickId_fkey" FOREIGN KEY ("clickId") REFERENCES "ClickEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversion" ADD CONSTRAINT "Conversion_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversion" ADD CONSTRAINT "Conversion_clickId_fkey" FOREIGN KEY ("clickId") REFERENCES "ClickEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Les livraisons existantes étaient toutes des clics ; plus de valeur par défaut ensuite.
ALTER TABLE "WebhookDelivery" ALTER COLUMN "event" DROP DEFAULT;

-- Backfill du compteur atomique à partir des clics déjà enregistrés.
UPDATE "Link" l SET "clickCount" = c.n
FROM (SELECT "linkId", COUNT(*)::int AS n FROM "ClickEvent" GROUP BY "linkId") c
WHERE c."linkId" = l."id";

-- Les clics déjà géolocalisés sont considérés comme enrichis ; les autres seront repris par la maintenance.
UPDATE "ClickEvent" SET "enrichedAt" = "clickedAt" WHERE "country" IS NOT NULL;
