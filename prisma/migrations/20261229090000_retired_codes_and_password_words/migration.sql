-- Code d'un lien supprimé : réservé au workspace qui l'avait. Un lien imprimé ou partagé ne doit
-- pas mener un jour chez un autre client. Pas de clé étrangère : la réserve survit au workspace.
CREATE TABLE "RetiredCode" (
    "code" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetiredCode_pkey" PRIMARY KEY ("code")
);

-- En base et non dans l'application : couvre aussi les liens supprimés avec leur workspace.
CREATE FUNCTION "retire_link_code"() RETURNS trigger AS $$
BEGIN
    INSERT INTO "RetiredCode" ("code", "workspaceId") VALUES (OLD."code", OLD."workspaceId")
    ON CONFLICT ("code") DO UPDATE SET "workspaceId" = EXCLUDED."workspaceId", "retiredAt" = EXCLUDED."retiredAt";
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Link_retire_code" AFTER DELETE ON "Link" FOR EACH ROW EXECUTE FUNCTION "retire_link_code"();

-- Liens déjà supprimés, d'après le journal d'audit : le dernier propriétaire connu.
INSERT INTO "RetiredCode" ("code", "workspaceId", "retiredAt")
SELECT DISTINCT ON ("payload"->>'code') "payload"->>'code', "workspaceId", "occurredAt"
FROM "AuditEntry"
WHERE "kind" = 'link.deleted' AND "workspaceId" IS NOT NULL AND "payload"->>'code' IS NOT NULL
ORDER BY "payload"->>'code', "occurredAt" DESC;

-- Mots refusés comme base d'un mot de passe de compte, modifiables dans « Detection rules ».
ALTER TABLE "DetectionRules" ADD COLUMN "passwordWords" TEXT[] DEFAULT ARRAY[]::TEXT[];
UPDATE "DetectionRules" SET "passwordWords" = ARRAY['password', 'passwort', 'motdepasse', 'mdp', 'passe', 'pass', 'secret', 'changeme', 'admin', 'administrator', 'administrateur', 'root', 'user', 'utilisateur', 'login', 'guest', 'test', 'demo', 'default', 'master', 'temp', 'temporary', 'welcome', 'bienvenue', 'hello', 'bonjour', 'salut', 'letmein', 'access', 'open', 'sesame', 'trustno', 'trustme', 'whatever', 'azerty', 'azertyuiop', 'qwerty', 'qwertyuiop', 'qwertz', 'qsdfghjklm', 'asdfgh', 'asdfghjkl', 'zxcvbn', 'zxcvbnm', 'wxcvbn', 'abc', 'abcd', 'iloveyou', 'jetaime', 'love', 'amour', 'doudou', 'loulou', 'chouchou', 'cheri', 'cherie', 'bebe', 'coucou', 'soleil', 'sunshine', 'princess', 'princesse', 'prince', 'angel', 'ange', 'monkey', 'dragon', 'football', 'baseball', 'basketball', 'soccer', 'hockey', 'tigger', 'tiger', 'lion', 'panda', 'superman', 'batman', 'spiderman', 'pokemon', 'naruto', 'starwars', 'matrix', 'shadow', 'ninja', 'hunter', 'killer', 'marseille', 'paris', 'lyon', 'france', 'london', 'lome', 'togo', 'kara', 'accra', 'ghana', 'abidjan', 'cotonou', 'benin', 'dakar', 'senegal', 'nigeria', 'africa', 'afrique', 'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'janvier', 'fevrier', 'mars', 'avril', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre', 'spring', 'summer', 'autumn', 'winter', 'printemps', 'ete', 'automne', 'hiver', 'monday', 'lundi', 'sunday', 'dimanche', 'computer', 'ordinateur', 'internet', 'google', 'facebook', 'whatsapp', 'samsung', 'iphone', 'microsoft', 'windows', 'jesus', 'dieu', 'god', 'bless', 'merci', 'freedom', 'liberte', 'klio', 'company', 'entreprise', 'business', 'office', 'bureau']::TEXT[] WHERE "workspaceId" IS NULL;
