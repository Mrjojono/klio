-- Politiques de sécurité par workspace et par lien (ADR-007).

CREATE TYPE "SecurityMode" AS ENUM ('OFF', 'MONITOR', 'PROTECT', 'STRICT');

ALTER TYPE "SecurityAction" ADD VALUE 'MONITORED';

CREATE TABLE "SecurityPolicy" (
    "workspaceId" TEXT NOT NULL,
    "mode" "SecurityMode" NOT NULL,
    "protectedDomains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowlist" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "blocklist" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedByUserId" TEXT,
    CONSTRAINT "SecurityPolicy_pkey" PRIMARY KEY ("workspaceId")
);

ALTER TABLE "SecurityPolicy" ADD CONSTRAINT "SecurityPolicy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Link" ADD COLUMN "securityMode" "SecurityMode";
