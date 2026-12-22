-- Visiteurs uniques sur de longues périodes : additionner les uniques de chaque jour et de
-- chaque lien compte plusieurs fois un visiteur qui revient. On garde à la place un résumé
-- HyperLogLog (2 048 registres, erreur d'environ 2,3 %), qui se fusionne sans double compte.

-- Entrée du résumé pour un visiteur : registre * 64 + rang (position du premier bit à 1).
-- md5 plutôt que hashtext : résultat identique d'une version de PostgreSQL à l'autre.
CREATE OR REPLACE FUNCTION "visitor_sketch_entry"("visitor" text) RETURNS integer AS $$
    SELECT substring(h.b FROM 1 FOR 11)::int * 64
         + CASE strpos(substring(h.b FROM 12 FOR 53)::text, '1')
               WHEN 0 THEN 54
               ELSE strpos(substring(h.b FROM 12 FOR 53)::text, '1')
           END
    FROM (SELECT ('x' || left(md5("visitor"), 16))::bit(64) AS b) h
$$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

ALTER TABLE "ClickDaily"
    ADD COLUMN "humanSketch" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    ADD COLUMN "botSketch" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    DROP COLUMN "uniqueVisitors",
    DROP COLUMN "humanUniqueVisitors";

-- Historique existant.
UPDATE "ClickDaily" d
SET "humanSketch" = s.human, "botSketch" = s.bot
FROM (
    SELECT r."day", r."linkId",
           COALESCE(array_agg(r.entry) FILTER (WHERE NOT r."isBot"), ARRAY[]::int[]) AS human,
           COALESCE(array_agg(r.entry) FILTER (WHERE r."isBot"), ARRAY[]::int[]) AS bot
    FROM (
        SELECT e."day", e."linkId", e."isBot", MAX(e.entry) AS entry
        FROM (
            SELECT "clickedAt"::date AS "day", "linkId", "isBot", "visitor_sketch_entry"("ipHash") AS entry
            FROM "ClickEvent" WHERE "ipHash" IS NOT NULL
        ) e
        GROUP BY e."day", e."linkId", e."isBot", e.entry / 64
    ) r
    GROUP BY r."day", r."linkId"
) s
WHERE s."day" = d."day" AND s."linkId" = d."linkId";
