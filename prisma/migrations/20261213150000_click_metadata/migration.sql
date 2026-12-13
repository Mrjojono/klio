-- Métadonnées de clic pour l'analyse : réseau, langue, versions, UTM.
ALTER TABLE "ClickEvent"
    ADD COLUMN "region" TEXT,
    ADD COLUMN "timezone" TEXT,
    ADD COLUMN "asn" INTEGER,
    ADD COLUMN "asOrg" TEXT,
    ADD COLUMN "network" TEXT,
    ADD COLUMN "language" TEXT,
    ADD COLUMN "browserVersion" TEXT,
    ADD COLUMN "osVersion" TEXT,
    ADD COLUMN "deviceModel" TEXT,
    ADD COLUMN "utmSource" TEXT,
    ADD COLUMN "utmMedium" TEXT,
    ADD COLUMN "utmCampaign" TEXT;
