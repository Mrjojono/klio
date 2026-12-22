-- HTTPS des domaines personnalisés chez l'hébergeur (Render).
ALTER TABLE "Domain" ADD COLUMN "hostingStatus" TEXT,
ADD COLUMN "hostingError" TEXT;
