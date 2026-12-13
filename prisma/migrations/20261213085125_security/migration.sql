-- CreateEnum
CREATE TYPE "ScanVerdict" AS ENUM ('ALLOW', 'WARN', 'BLOCK');

-- CreateEnum
CREATE TYPE "SecurityAction" AS ENUM ('ALLOWED', 'WARNED', 'BYPASSED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "AbuseStatus" AS ENUM ('OPEN', 'DISMISSED', 'ACTIONED');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'RUNNING', 'ENDED');

-- AlterEnum
ALTER TYPE "LinkStatus" ADD VALUE 'BLOCKED';

-- AlterTable
ALTER TABLE "Link" ADD COLUMN     "blockedAt" TIMESTAMP(3),
ADD COLUMN     "blockedReason" TEXT,
ADD COLUMN     "lastScanAt" TIMESTAMP(3),
ADD COLUMN     "riskScore" INTEGER;

-- CreateTable
CREATE TABLE "UrlScan" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "urlHash" TEXT NOT NULL,
    "finalUrl" TEXT,
    "chain" JSONB NOT NULL,
    "signals" JSONB NOT NULL,
    "score" INTEGER NOT NULL,
    "verdict" "ScanVerdict" NOT NULL,
    "incomplete" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "trigger" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UrlScan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScanScreenshot" (
    "scanId" TEXT NOT NULL,
    "png" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScanScreenshot_pkey" PRIMARY KEY ("scanId")
);

-- CreateTable
CREATE TABLE "SecurityEvent" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "linkId" TEXT,
    "url" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "action" "SecurityAction" NOT NULL,
    "score" INTEGER NOT NULL,
    "scanId" TEXT,
    "ipHash" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbuseReport" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "details" TEXT,
    "contact" TEXT,
    "ipHash" TEXT NOT NULL,
    "status" "AbuseStatus" NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "AbuseReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhishingCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "subject" TEXT NOT NULL,
    "fromName" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "text" TEXT,
    "trainingUrl" TEXT,
    "anonymized" BOOLEAN NOT NULL DEFAULT true,
    "authorizedBy" TEXT NOT NULL,
    "employeesInformedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "launchedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "PhishingCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignTarget" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "firstName" TEXT,
    "department" TEXT,
    "token" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "sendError" TEXT,
    "openedAt" TIMESTAMP(3),
    "clickedAt" TIMESTAMP(3),
    "clickCount" INTEGER NOT NULL DEFAULT 0,
    "reportedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UrlScan_urlHash_createdAt_idx" ON "UrlScan"("urlHash", "createdAt");

-- CreateIndex
CREATE INDEX "UrlScan_createdAt_idx" ON "UrlScan"("createdAt");

-- CreateIndex
CREATE INDEX "SecurityEvent_createdAt_idx" ON "SecurityEvent"("createdAt");

-- CreateIndex
CREATE INDEX "SecurityEvent_host_createdAt_idx" ON "SecurityEvent"("host", "createdAt");

-- CreateIndex
CREATE INDEX "SecurityEvent_linkId_createdAt_idx" ON "SecurityEvent"("linkId", "createdAt");

-- CreateIndex
CREATE INDEX "AbuseReport_status_createdAt_idx" ON "AbuseReport"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AbuseReport_linkId_ipHash_key" ON "AbuseReport"("linkId", "ipHash");

-- CreateIndex
CREATE INDEX "PhishingCampaign_createdAt_idx" ON "PhishingCampaign"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignTarget_token_key" ON "CampaignTarget"("token");

-- CreateIndex
CREATE INDEX "CampaignTarget_campaignId_idx" ON "CampaignTarget"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignTarget_campaignId_email_key" ON "CampaignTarget"("campaignId", "email");

-- CreateIndex
CREATE INDEX "Link_status_lastScanAt_idx" ON "Link"("status", "lastScanAt");

-- AddForeignKey
ALTER TABLE "ScanScreenshot" ADD CONSTRAINT "ScanScreenshot_scanId_fkey" FOREIGN KEY ("scanId") REFERENCES "UrlScan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityEvent" ADD CONSTRAINT "SecurityEvent_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AbuseReport" ADD CONSTRAINT "AbuseReport_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignTarget" ADD CONSTRAINT "CampaignTarget_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "PhishingCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
