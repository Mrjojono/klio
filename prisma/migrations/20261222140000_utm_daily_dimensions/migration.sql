-- Agrégats quotidiens de deux nouvelles dimensions (utmMedium, utmCampaign) pour l'historique ;
-- le worker les tient ensuite à jour avec les autres.
INSERT INTO "ClickDailyDimension" ("day", "linkId", "workspaceId", "dimension", "value", "clicks", "humanClicks")
SELECT (c."clickedAt")::date, c."linkId", MIN(c."workspaceId"), d.dimension, COALESCE(d.value, 'unknown'),
       COUNT(*)::int, COUNT(*) FILTER (WHERE NOT c."isBot")::int
FROM "ClickEvent" c
CROSS JOIN LATERAL (VALUES ('utmMedium', c."utmMedium"), ('utmCampaign', c."utmCampaign")) AS d(dimension, value)
WHERE c."workspaceId" IS NOT NULL
GROUP BY 1, c."linkId", d.dimension, COALESCE(d.value, 'unknown')
ON CONFLICT DO NOTHING;
