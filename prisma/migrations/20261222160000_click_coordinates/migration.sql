-- Position approximative du clic (IP), arrondie à 0,1° : carte des analytics (ADR-015).
ALTER TABLE "ClickEvent" ADD COLUMN "latitude" DOUBLE PRECISION, ADD COLUMN "longitude" DOUBLE PRECISION;

-- Agrégats quotidiens par lieu. Les clics passés n'ont que leur pays ; le worker tient la suite à jour.
INSERT INTO "ClickDailyDimension" ("day", "linkId", "workspaceId", "dimension", "value", "clicks", "humanClicks")
SELECT ("clickedAt")::date, "linkId", MIN("workspaceId"), 'place',
       COALESCE(CASE WHEN "countryCode" IS NOT NULL THEN jsonb_build_array("countryCode", "country")::text END, 'unknown'),
       COUNT(*)::int, COUNT(*) FILTER (WHERE NOT "isBot")::int
FROM "ClickEvent"
WHERE "workspaceId" IS NOT NULL
GROUP BY 1, 2, 5
ON CONFLICT DO NOTHING;
