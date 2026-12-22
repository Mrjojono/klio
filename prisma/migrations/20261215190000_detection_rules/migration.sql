-- Règles de détection en base (ADR-010) : remplacent les listes codées en dur.
CREATE TABLE "DetectionRules" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "brands" JSONB NOT NULL DEFAULT '{}',
    "phishingWords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "riskySuffixes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "shorteners" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hostingNetworks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mobileNetworks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "confusables" JSONB NOT NULL DEFAULT '{}',
    "scores" JSONB NOT NULL DEFAULT '{}',
    "limits" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedByUserId" TEXT,

    CONSTRAINT "DetectionRules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DetectionRules_workspaceId_key" ON "DetectionRules"("workspaceId");

ALTER TABLE "DetectionRules" ADD CONSTRAINT "DetectionRules_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Une seule ligne de règles communes (workspaceId NULL).
CREATE UNIQUE INDEX "DetectionRules_platform_key" ON "DetectionRules"((1)) WHERE "workspaceId" IS NULL;

-- Valeurs de départ des règles communes : marques très imitées, mots d'hameçonnage,
-- extensions jetables, raccourcisseurs, opérateurs (hébergeurs, mobiles), caractères
-- trompeurs, poids des indices et seuils. Modifiables ensuite depuis la console.
INSERT INTO "DetectionRules" ("id", "workspaceId", "brands", "phishingWords", "riskySuffixes", "shorteners", "hostingNetworks", "mobileNetworks", "confusables", "scores", "limits")
VALUES (
    'platform',
    NULL,
    '{"paypal": ["paypal.com", "paypal.me", "paypalobjects.com"], "microsoft": ["microsoft.com", "microsoftonline.com", "live.com"], "office365": ["office.com", "microsoft.com"], "outlook": ["outlook.com", "live.com", "office.com"], "onedrive": ["onedrive.com", "live.com"], "sharepoint": ["sharepoint.com"], "netflix": ["netflix.com"], "facebook": ["facebook.com", "fb.com"], "instagram": ["instagram.com"], "whatsapp": ["whatsapp.com", "whatsapp.net"], "linkedin": ["linkedin.com"], "icloud": ["icloud.com", "apple.com"], "appleid": ["apple.com"], "gmail": ["gmail.com", "google.com"], "youtube": ["youtube.com", "youtu.be"], "dropbox": ["dropbox.com"], "docusign": ["docusign.com", "docusign.net"], "wetransfer": ["wetransfer.com"], "adobe": ["adobe.com"], "coinbase": ["coinbase.com"], "binance": ["binance.com"], "metamask": ["metamask.io"], "ebay": ["ebay.com", "ebay.fr"], "aliexpress": ["aliexpress.com"], "dhl": ["dhl.com", "dhl.de", "dhl.fr"], "fedex": ["fedex.com"], "laposte": ["laposte.fr", "laposte.net"], "colissimo": ["colissimo.fr", "laposte.fr"], "chronopost": ["chronopost.fr"], "ameli": ["ameli.fr"], "bnpparibas": ["bnpparibas", "bnpparibas.com", "mabanque.bnpparibas"], "creditagricole": ["credit-agricole.fr", "credit-agricole.com"], "societegenerale": ["societegenerale.fr", "societegenerale.com"], "labanquepostale": ["labanquepostale.fr"], "wellsfargo": ["wellsfargo.com"], "bankofamerica": ["bankofamerica.com"]}'::JSONB,
    ARRAY['login', 'signin', 'logon', 'secure', 'security', 'verify', 'verification', 'account', 'update', 'confirm', 'unlock', 'suspended', 'billing', 'wallet', 'support', 'password', 'recovery', 'authenticate']::TEXT[],
    ARRAY['xyz', 'top', 'icu', 'click', 'buzz', 'rest', 'cfd', 'sbs', 'zip', 'mov', 'tk', 'ml', 'ga', 'cf', 'gq', 'monster', 'cyou']::TEXT[],
    ARRAY['bit.ly', 'bitly.com', 't.co', 'tinyurl.com', 'goo.gl', 'ow.ly', 'is.gd', 'v.gd', 'buff.ly', 'rebrand.ly', 'cutt.ly', 'shorturl.at', 'rb.gy', 't.ly', 'tiny.cc', 'lnkd.in', 's.id', 'shorte.st', 'adf.ly', 'bl.ink', 'short.io', 'qrco.de', 'linktr.ee', 'urlz.fr', 'x.co', 'trib.al', 'dlvr.it', 'soo.gd', 'clck.ru', 'u.to']::TEXT[],
    ARRAY['amazon', 'aws', 'google cloud', 'google llc', 'microsoft', 'azure', 'digitalocean', 'ovh', 'hetzner', 'linode', 'akamai', 'oracle', 'alibaba', 'tencent', 'scaleway', 'online s.a.s', 'vultr', 'choopa', 'contabo', 'leaseweb', 'm247', 'datacamp', 'hostinger', 'ionos', 'fastly', 'proofpoint', 'mimecast', 'barracuda', 'trend micro']::TEXT[],
    ARRAY['mobile', 'wireless', 'cellular', 'mtn ', 'safaricom', 'airtel']::TEXT[],
    '{"а": "a", "в": "b", "с": "c", "ԁ": "d", "е": "e", "ё": "e", "һ": "h", "н": "h", "і": "l", "ї": "l", "ј": "j", "к": "k", "ӏ": "l", "м": "m", "о": "o", "р": "p", "ԛ": "q", "ѕ": "s", "т": "t", "у": "y", "х": "x", "ԝ": "w", "ү": "y", "ь": "b", "п": "n", "г": "r", "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "l", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ω": "w", "ı": "l", "ł": "l", "ɡ": "g", "ø": "o", "ß": "ss", "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g", "|": "l", "i": "l"}'::JSONB,
    '{"tld_swap": 60, "homograph": 80, "typosquat": 70, "brand_in_subdomain": 60, "brand_in_domain": 50, "brand_impersonation": 40, "phishing_words": 15, "risky_tld": 10, "mixed_script": 60, "idn": 15, "many_subdomains": 10, "ip_host": 30, "invalid_url": 30, "credentials_in_url": 40, "no_tls": 10, "unusual_port": 10, "long_redirect_chain": 10, "nested_shortener": 15, "redirect_to_internal": 40, "very_new_domain": 45, "new_domain": 25, "urlhaus_known": 30}'::JSONB,
    '{"typosquatMinLength": 4, "typosquatTwoEditsLength": 8, "brandInDomainMinLength": 5, "manySubdomains": 4, "phishingWordsMin": 2, "longRedirectChainHops": 4, "veryNewDomainDays": 7, "newDomainDays": 30}'::JSONB
);
