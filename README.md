# Klio

**En ligne** : console [klio-web.vercel.app](https://klio-web.vercel.app) · API [klio-api.onrender.com](https://klio-api.onrender.com/health) · documentation de l'API [klio-api.onrender.com/docs](https://klio-api.onrender.com/docs) · console : [Mrjojono/klio-web](https://github.com/Mrjojono/klio-web)

> Offre gratuite : l'API s'endort après 15 min sans trafic, la première requête qui suit prend environ une minute.

Liens courts avec **traçage complet des clics** : chaque clic est enregistré (date, pays, ville, navigateur, OS, appareil, provenance, robot ou humain), visible en direct, exportable, et **vérifiable** grâce à des preuves Merkle ancrées sur une blockchain.

## Fonctionnalités

| Domaine | Ce que fait Klio |
|---|---|
| Liens | Alias personnalisés, tags, UTM, expiration, limite de clics stricte, mot de passe, création en masse, QR code PNG/SVG |
| Traçage | Journal détaillé de chaque clic : pays, région, ville, réseau (ASN, opérateur, hébergeur/mobile), langue, navigateur et OS avec version, modèle d'appareil, provenance, UTM. Filtrage des robots (aperçus Slack/WhatsApp/X, scanners de messagerie venant de centres de données), visiteurs uniques sans stocker l'IP, géolocalisation locale (DB-IP Lite ou MaxMind) ou ip-api |
| Analytics | Totaux, série temporelle (heure/jour), répartitions par pays, ville, navigateur, OS, appareil, provenance et variante, export CSV |
| Temps réel | Flux SSE des clics (`/api/events`), tableau de bord web `/dashboard` |
| Routage | Règles par pays / appareil / OS, tests A/B pondérés, transmission des paramètres de la requête |
| Aperçus | Carte Open Graph personnalisée (titre, description, image) servie aux robots |
| Conversions | Paramètre `klio_id` ajouté à la destination, API `POST /api/track/conversion` (leads, ventes, idempotente) |
| Alertes de clics | Pic anormal sur un lien (10 dernières minutes contre les 7 derniers jours) : page « Click alerts », e-mail aux admins, webhook `link.click_spike`. Seuils par workspace (`PUT /api/workspace/click-alerts`). Rien n'est bloqué |
| Webhooks | `click.created`, `link.expired`, `link.disabled`, `link.click_spike`, `conversion.created`, `webhook.test` ; signature [Standard Webhooks](https://www.standardwebhooks.com), réessais, historique, renvoi manuel |
| Preuves | Lots horaires de clics en arbre de Merkle, racine publiée sur `KlioRegistry` (EVM), preuve par clic, détection de falsification en base, page publique `/verify/:code` |
| Anti-phishing | Analyse de la destination **au moment du clic** (score 0-100 : laisser passer, avertir, bloquer), flux de menaces (OpenPhish, URLhaus, Safe Browsing), détection d'imitation de domaine, âge du domaine (RDAP), résolution des chaînes de redirections |
| E-mail | Réécriture des liens des e-mails entrants (filtre Postfix), vérificateur `verif@` qui répond avec verdict, destination finale et captures d'écran |
| Sensibilisation | Campagnes d'exercices de phishing (autorisation et information préalables obligatoires, résultats agrégés par service, aucune collecte d'identifiants) |
| Auto-protection | Revérification périodique des liens, blocage automatique d'un lien devenu dangereux, signalement d'abus public, alertes pour l'équipe sécurité |
| Sécurité | Clé admin optionnelle, protection SSRF (webhooks, redirections, captures), blocage des boucles, limitation de débit |

## Architecture

```
src/
├── config/env.ts            Configuration validée (Zod) au démarrage
├── domain/                  Entités, règles métier, interfaces (aucune dépendance technique)
├── application/             Cas d'usage (redirection, création, stats, ancrage…)
├── infrastructure/          Prisma, BullMQ, Redis, MaxMind, viem, sécurité
├── interface/http/          Fastify : routes, schémas, erreurs, pages HTML
├── shared/                  Merkle, empreinte des clics, codes, URL
├── container.ts             Assemblage des dépendances (seul endroit qui instancie)
├── server.ts                Point d'entrée API
└── workers.ts               Point d'entrée des workers
```

### Parcours d'un clic

```
GET /:code
  ├─ lien introuvable / expiré / désactivé → page 404 / 410
  ├─ mot de passe → formulaire (POST /:code)
  ├─ robot + aperçu → carte Open Graph (clic tracé, non compté)
  └─ humain : UPDATE atomique du compteur + INSERT du clic (une transaction)
       → 302 vers la destination (routage, paramètres, klio_id)
       → job "click.process" (géoloc, diffusion SSE, webhook)

Toutes les heures : clics enrichis → arbre de Merkle → racine en base → KlioRegistry.anchorRoot()
Toutes les minutes : expiration des liens + reprise des clics non traités
```

`maxClicks` est garanti même sous charge : la vérification et l'incrément se font dans une seule requête SQL (testé avec 30 clics simultanés pour une limite de 5).

## Démarrage rapide

```bash
bun install
cp .env-example .env                 # ajuster si besoin
docker compose up -d                 # Postgres + Redis
bun run db:deploy                    # migrations
bun run dev:all                      # migrations, puis API (http://127.0.0.1:3000) + workers dans le même terminal
# ou séparément : bun run dev  puis, dans un autre terminal, bun run dev:workers
# Sans les workers : pas d'ancrage, de webhooks, de géolocalisation ni de synchronisation des flux.
```

- Tableau de bord : http://127.0.0.1:3000/dashboard
- Documentation interactive de l'API (OpenAPI) : http://127.0.0.1:3000/docs

```bash
curl -X POST http://127.0.0.1:3000/api/links \
  -H 'content-type: application/json' \
  -d '{"targetUrl":"https://example.com","alias":"promo","maxClicks":100,"publicStats":true}'
```

Hors mode ouvert, ajoute `-H "Authorization: Bearer <clé>"` aux appels `/api`. La clé est une clé d'API de workspace (`klio_…`) ou `ADMIN_API_KEY`. Voir « Comptes et workspaces ».

## API (résumé)

Les routes acceptent l'id (UUID) **ou** le code court du lien. La liste complète est sur `/docs`.

- **Version** : `/api/v1/...` est l'adresse stable ; `/api/...` en est l'alias. Chaque réponse porte `klio-api-version`.
- **Idempotence** : toute écriture accepte `Idempotency-Key: <8 à 128 caractères>`. La même clé avec la même requête rejoue la première réponse pendant 24 h (`idempotent-replayed: true`), sans refaire l'opération. Même clé, autre requête : 422 ; requête encore en cours : 409. Les erreurs 5xx ne sont pas gardées.
- **Quotas** : en plus de la limite par IP (`RATE_LIMIT_MAX`), chaque workspace a `WORKSPACE_RATE_LIMIT` requêtes `/api` par minute (600 par défaut, 0 : sans quota), avec les en-têtes `x-ratelimit-*` et 429 au-delà. Le super-admin n'est pas compté.

| Méthode | Route | Rôle |
|---|---|---|
| `GET` `POST` | `/api/auth/session` · `/api/auth/login` · `/api/auth/logout` | Session de la console web (cookie `httpOnly`, `SameSite=Strict`) |
| `POST` | `/api/links` · `/api/links/bulk` | Créer un ou plusieurs liens |
| `GET` | `/api/links?status=&tag=&q=&folderId=&campaignId=&cursor=` | Lister (pagination par curseur ; `folderId=none` : hors dossier) |
| `GET` | `/api/links/export.csv?…` | Export CSV des liens (mêmes filtres), réimportable par la console |
| `GET` `PATCH` `DELETE` | `/api/links/:ref` | Lire, modifier (`null` efface un champ), supprimer. Chaque changement va à l'historique (`/api/audit?subjectId=<id du lien>`) |
| `GET` `POST` `PATCH` `DELETE` | `/api/folders` · `/api/folders/:id` | Dossiers (un lien dans un dossier au plus : `folderId`) |
| `GET` `POST` `PATCH` `DELETE` | `/api/marketing-campaigns` · `/:id` | Campagnes marketing (un lien peut être dans plusieurs) |
| `POST` | `/api/marketing-campaigns/:id/links` | Ajouter ou retirer des liens `{ add, remove }` (ids ou codes, 500 au plus) |
| `GET` | `/api/marketing-campaigns/:id/stats` · `/api/marketing-campaigns/compare?ids=a,b` | Résultats d'une campagne · comparaison de 2 à 5 campagnes |
| `GET` | `/api/overview?from=&to=&folderId=&campaignId=` | Vue d'ensemble (agrégats quotidiens au-delà de 31 jours) |
| `GET` | `/api/analytics/breakdown?dimension=&limit=&offset=` · `/api/analytics/top-links` | Répartition complète d'une dimension, liens classés : paginés |
| `GET` | `/api/links/:ref/stats?from=&to=&interval=&includeBots=` | Statistiques |
| `GET` | `/api/links/:ref/clicks` · `/clicks.csv` | Journal des clics, export CSV |
| `GET` | `/api/events?link=` | Flux SSE en direct |
| `PUT` `DELETE` | `/api/links/:ref/webhook` | Configurer / retirer le webhook |
| `POST` | `/api/links/:ref/webhook/test` | Envoyer un événement de test |
| `GET` | `/api/links/:ref/webhook/deliveries` | Historique des livraisons (`…/:id/redeliver` pour renvoyer) |
| `GET` | `/api/webhooks/deliveries?status=FAILED` · `/api/webhooks/reliability?days=` | File des échecs du workspace, taux de succès |
| `POST` | `/api/webhooks/deliveries/retry-failed` | Relancer les échecs (tous, ou `{ ids }`, 100 au plus) |
| `GET` `PUT` | `/api/workspace/security-policy` | Politique de protection du workspace (ADMIN pour modifier) |
| `GET` `POST` `PATCH` `DELETE` | `/api/domains` · `/api/domains/:id/verify` | Domaines personnalisés (ADMIN pour modifier) |
| `POST` | `/api/track/conversion` | Enregistrer une conversion |
| `GET` `POST` | `/api/anchors` · `/api/anchors/run` | Lots d'ancrage, déclenchement manuel |
| `GET` | `/api/clicks/:id/proof` | Preuve d'un clic + vérification on-chain |
| `POST` | `/api/check` | Vérificateur : verdict, score, signaux, chaîne de redirections, capture |
| `POST` | `/api/check/batch` | Analyse groupée rapide (jusqu'à 50 URL, budget de temps) pour les passerelles mail |
| `GET` | `/api/audit` · `/api/audit/:id/proof` | Journal d'audit de sécurité, preuve d'intégrité et on-chain |
| `GET` `POST` | `/api/security/registry` · `/api/security/registry/watch` | Rôles du contrat, surveillance |
| `GET` | `/api/scans/:id` · `/api/scans/:id/screenshot` | Résultat d'analyse, capture PNG |
| `POST` | `/api/links/:ref/scan` | Réanalyser un lien maintenant |
| `POST` | `/api/safe-links` | Convertir des URL en liens protégés `/s/…` |
| `POST` | `/api/mail/rewrite` · `/api/mail/check` | E-mail brut (`message/rfc822`) : réécrire les liens · vérifier et répondre |
| `GET` | `/api/security/events` · `/api/security/summary` | Décisions prises au clic, synthèse |
| `GET` `POST` | `/api/security/feeds` · `/api/security/feeds/sync` | État des flux de menaces, synchronisation |
| `GET` `POST` | `/api/abuse-reports` · `/api/abuse-reports/:id/resolve` | Signalements, décision (`dismiss` ou `block`) |
| `POST` `GET` | `/api/campaigns` · `/:id` · `/:id/targets` · `/:id/launch` · `/:id/end` | Campagnes de sensibilisation |
| `GET` | `/:code` · `/:code/qr` | Redirection, QR code (publics) |
| `POST` | `/:code/report` | Signaler un lien (public, 5/h par IP) |
| `GET` | `/s/:jeton` | Lien protégé d'e-mail : vérification au clic puis redirection |
| `GET` `POST` | `/verify/:code` · `/verify/:code/report.json` · `/verify` | Vérification publique |

### Comptes et workspaces

Chaque lien, campagne et entrée du journal appartient à un **workspace**. Les clics, conversions, webhooks et signalements suivent leur lien. Une requête ne voit que son workspace ; le reste répond 404. Décision : `klio-knowledge/decisions/ADR-005`.

| Rôle | Peut |
|---|---|
| `VIEWER` | lire |
| `MEMBER` | créer et modifier liens et campagnes |
| `ADMIN` | gérer membres, invitations, clés d'API |
| `OWNER` | tout, y compris les owners et la suppression du workspace |

- **Mode ouvert** : sans `ADMIN_API_KEY` et sans aucun compte, `/api` est ouvert sur le workspace par défaut, comme avant.
- **Invitations** : `POST /api/workspace/invitations { email, role }` envoie un e-mail si `SMTP_URL`, `MAIL_FROM` et `CONSOLE_URL` sont définies. La réponse contient toujours le jeton, avec `emailed: true` ou `false` : en cas d'échec, le lien se transmet à la main. `POST /api/workspace/invitations/:id/resend` crée un nouveau lien, et l'ancien cesse de marcher.
- **Premier compte** : `POST /api/auth/setup { email, name, password, adminKey? }`, possible tant qu'aucun compte n'existe. Il demande `adminKey` quand `ADMIN_API_KEY` est définie. Ce compte est super-admin et owner du workspace `default`, qui contient toutes les données d'avant.
- **Comptes suivants** : sur invitation (`POST /api/workspace/invitations`, puis `POST /api/auth/invitations/accept`). Avec `ALLOW_SIGNUP=true`, l'inscription est libre (`POST /api/auth/signup`) et chaque inscrit reçoit son propre workspace.
- **Clés d'API** : `POST /api/workspace/api-keys { name, role }`. La clé (`klio_…`) n'est affichée qu'une fois ; seule son empreinte est stockée. Elle s'utilise en `Authorization: Bearer` et est révocable.
- **`ADMIN_API_KEY`** : clé du super-admin, pour les scripts et le secours. Elle agit sur le workspace désigné par `x-klio-workspace` (sinon `default`). Les actions de plateforme lui sont réservées, ainsi qu'aux comptes super-admin : synchroniser les flux, lancer un ancrage, surveiller le contrat.
- **Choix du workspace** : en-tête `x-klio-workspace: <id ou slug>` (ou `?workspace=` en `GET`, pour SSE et téléchargements). Sans lui, c'est le premier workspace du membre.

### Domaines personnalisés

Un workspace peut servir ses liens sur son propre domaine, comme `go.acme.com/promo`. Décision : `klio-knowledge/decisions/ADR-008`.

1. `POST /api/domains { hostname: "go.acme.com", rootRedirectUrl? }`. La réponse donne les deux enregistrements DNS à créer :
   - `TXT _klio.go.acme.com` = `klio-verify=…`, la preuve de propriété ;
   - `CNAME go.acme.com` → l'hôte de `PUBLIC_BASE_URL`.
2. `POST /api/domains/:id/verify` lit le TXT. Les workers revérifient chaque jour : si le TXT disparaît, le domaine cesse d'être servi.
3. Un lien prend le domaine avec `domain: "go.acme.com"` (à la création ou en `PATCH`, `null` pour revenir). Son `shortUrl` change en conséquence, et `qrUrl` reste sur l'hôte principal.

Comportement par hôte :

- Sur le domaine du client, seuls ses liens répondent (et leur `/qr`). La racine `/` redirige vers `rootRedirectUrl`, sinon 404. L'API, la console, `/verify` et `/s/` y répondent 404.
- Les liens restent joignables sur l'hôte principal.
- Les codes restent uniques sur toute la plateforme.

**HTTPS sur Render** : avec `RENDER_API_KEY` (clé d'API Render, secret ; Render → Account settings → API keys), Klio ajoute chaque domaine vérifié au service web (`RENDER_SERVICE_ID`, posé par Render), qui émet et renouvelle le certificat. Le domaine est retiré quand sa preuve TXT disparaît ou qu'il est supprimé. L'état (`https.status` : `attached`, `pending`, `error`) est dans la réponse et dans la console. L'offre Hobby inclut 2 domaines ; au-delà, Render demande un moyen de paiement et le refus s'affiche sur le domaine.

**HTTPS par un proxy** (sans `RENDER_API_KEY`) : avec Caddy, le TLS à la demande interroge Klio avant d'émettre un certificat :

```
{ on_demand_tls { ask http://127.0.0.1:3000/.well-known/klio/domain-check } }
https:// { tls { on_demand } reverse_proxy 127.0.0.1:3000 }
```

### Console web

La console ([klio-web](../klio-web), SvelteKit) se connecte avec `POST /api/auth/login { email, password }`. Elle accepte aussi `{ apiKey }` avec la clé admin. Elle reçoit un cookie de session signé valable 12 h. Changer de mot de passe ferme les autres sessions, et changer `ADMIN_API_KEY` ferme les sessions admin. Avec ce cookie, toute écriture doit porter l'en-tête `X-Requested-With` (protection anti-CSRF). Les scripts et intégrations utilisent `Authorization: Bearer`.

Les réponses principales ont un schéma Zod (`src/interface/http/responses.ts`). Il documente l'OpenAPI dont la console génère ses types, et il retire à l'envoi tout champ non déclaré.

## Webhooks

Chaque requête porte `webhook-id`, `webhook-timestamp` et `webhook-signature: v1,<base64>`, où la signature est `HMAC-SHA256(secret, "<id>.<timestamp>.<corps>")`. Un secret `whsec_…` est décodé en base64 ; il est généré par Klio si tu n'en fournis pas, et renvoyé **une seule fois**.

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret: string, headers: Headers, body: string) {
    const id = headers.get("webhook-id")!, ts = headers.get("webhook-timestamp")!;
    if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // anti-rejeu
    const key = secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret);
    const expected = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
    return headers.get("webhook-signature")!.split(" ").some((s) =>
        s.startsWith("v1,") && timingSafeEqual(Buffer.from(s.slice(3)), Buffer.from(expected)));
}
```

Une livraison est retentée avec un délai croissant. Après le dernier essai, elle passe en `FAILED` : c'est la file des échecs (*dead-letter queue*). `GET /api/webhooks/deliveries?status=FAILED` la liste pour tout le workspace, `GET /api/webhooks/reliability` donne le taux de succès et les liens en échec, et `POST /api/webhooks/deliveries/retry-failed` la relance.

Les webhooks ne peuvent pas viser le réseau privé (localhost, 10.x, 169.254.169.254…), sauf avec `ALLOW_PRIVATE_WEBHOOK_URLS=true` en développement.

### Webhooks du workspace

En plus du webhook d'un lien, un administrateur peut ajouter jusqu'à 10 adresses qui reçoivent les événements choisis de **tous** les liens : `/api/workspace/webhooks` (liste, ajout, `PATCH`, suppression, `/:id/test`). Le secret de signature n'est rendu qu'à la création.

## Conversions

Active `trackConversions` sur le lien : la destination reçoit `?klio_id=<clickId>`. Ton serveur le conserve (cookie, session), puis signale la conversion :

```bash
curl -X POST http://127.0.0.1:3000/api/track/conversion -H 'content-type: application/json' \
  -d '{"clickId":"<klio_id>","type":"SALE","amount":4990,"currency":"EUR","externalId":"order-42"}'
```

`externalId` rend l'appel idempotent. Les stats donnent alors leads, ventes, montants et taux de conversion.

## Analytics sur de longues périodes

Une période de plus de `ANALYTICS_ROLLUP_AFTER_DAYS` jours (31 par défaut) se lit dans des agrégats quotidiens (`ClickDaily`, `ClickDailyDimension`) plutôt que dans chaque clic. Les workers les recalculent toutes les `ANALYTICS_ROLLUP_MINUTES` minutes (10) pour le jour en cours et la veille.

- Les visiteurs uniques y sont estimés à environ 2 % près (HyperLogLog), sans compter deux fois un visiteur qui revient : la réponse porte `uniqueVisitorsEstimated: true`.
- L'intervalle suit la durée : heure (≤ 3 jours), jour (≤ 120 jours), semaine (≤ 2 ans), mois au-delà.
- Les répartitions complètes et le classement des liens sont paginés (`/api/analytics/breakdown`, `/api/analytics/top-links`).

## Statistiques vérifiables

Chaque clic est condensé en une empreinte :

```
keccak256(keccak256(abi.encode(string clickId, string linkCode, uint64 clickedAtMs,
                               bytes32 ipHash, string countryCode, string destinationUrl, bool isBot)))
```

Les empreintes d'un lot forment un arbre de Merkle (paires triées, compatible OpenZeppelin), dont la racine est publiée via `KlioRegistry.anchorRoot()`. Ensuite :

- `GET /api/clicks/:id/proof` renvoie la preuve, vérifie qu'elle est valide et que la racine est bien sur la chaîne, et indique si les données du clic ont été **modifiées en base** depuis l'ancrage (`dataIntact`).
- Un lien avec `publicStats: true` expose `/verify/:code` et `/verify/:code/report.json` : toutes les preuves, téléchargeables et vérifiables par un tiers avec `KlioRegistry.verifyLeaf(root, leaf, proof)` ou `POST /verify`.

Sans registre configuré, les racines sont calculées et stockées en base. Les preuves fonctionnent, mais sans horodatage public.

### Journal d'audit de sécurité ancré

Chaque décision de sécurité est écrite dans un journal append-only (`AuditEntry`) et ancrée **dans le même arbre** que les clics. C'est le cas des analyses, des blocages et avertissements au clic, des contournements, des blocages et déblocages de liens, des signalements d'abus et de leur résolution, du lancement et de la fin des campagnes, et des alertes du contrat. Une fois la racine publiée, personne, même un administrateur de la base, ne peut modifier, antidater ou supprimer une décision sans que la preuve échoue. C'est utile en cas d'incident (« le lien était-il bloqué à 14 h 02 ? ») et pour démontrer l'accord donné à une campagne.

```
payloadDigest = keccak256(JSON canonique du contenu, clés triées)
feuille       = keccak256(keccak256(abi.encode(string "klio.audit.v1", string entryId, string kind,
                                               string subjectId, uint64 occurredAtMs, bytes32 payloadDigest)))
```

L'étiquette `klio.audit.v1` empêche de confondre une feuille d'audit avec une feuille de clic. **Seule la racine est publiée** : aucune URL, adresse e-mail ou donnée d'employé ne va sur la chaîne (publique et définitive, donc incompatible avec le RGPD). Le journal ne contient ni IP, ni contact, ni détail libre des signalements.

- `GET /api/audit?kind=&subjectId=` : le journal.
- `GET /api/audit/:id/proof` : la preuve. `payloadIntact` vaut `false` si le contenu a été modifié, `entryIntact` vaut `false` si la date, le type ou le sujet ont changé ; s'ajoute la vérification on-chain.

### Clés et rôles du contrat

Le contrat sépare deux rôles :

| Rôle | Qui | Pouvoirs |
|---|---|---|
| `owner` | Un **Safe multisig** (par ex. 2 sur 3), jamais sur le serveur | Ajouter ou révoquer des anchorers, transférer la propriété (en 2 étapes : `transferOwnership` puis `acceptOwnership`) |
| `anchorer` | Le serveur Klio : `KLIO_ANCHOR_KEY`, ou mieux un signataire distant (`KLIO_ANCHOR_SIGNER_URL` + `KLIO_ANCHOR_ADDRESS` : Web3Signer adossé à AWS KMS, Azure Key Vault, HashiCorp Vault ou un HSM) | Seulement **ajouter** des racines |

Une clé d'ancrage volée ne peut donc ni effacer ni modifier l'historique. Elle peut seulement publier de fausses racines, que la surveillance détecte. `RootAnchored` indique l'adresse émettrice et `anchoredBy(root)` la conserve.

```bash
# Déploiement : la clé --key paie seulement le déploiement
KLIO_REGISTRY_OWNER=0x<Safe> KLIO_ANCHOR_ADDRESS=0x<serveur> ./hh.sh deploy --key 0x<clé jetable> --chain base

./hh.sh admin status                       # owner (multisig ?), anchorers autorisés
./hh.sh admin rotate 0x<nouvelle> 0x<ancienne>  # rotation : autorise la nouvelle PUIS révoque l'ancienne
./hh.sh admin revoke 0x<clé compromise>    # urgence
./hh.sh admin transfer-ownership 0x<Safe>  # puis accept-ownership depuis le Safe
```

Sans `--send`, ces commandes affichent un lot au format **Safe Transaction Builder**. On l'importe dans app.safe.global (Transaction Builder → Load), puis le quorum le signe. `--send` (avec `KLIO_OWNER_KEY`) ne sert qu'en développement, quand l'owner est une clé simple.

Rotation de la clé du serveur :
1. créer la nouvelle clé (ou le nouveau compte KMS) et l'alimenter en gas ;
2. faire signer par le Safe `admin rotate <nouvelle> <ancienne>` ;
3. remplacer la clé dans la configuration et redémarrer les workers.

Les racines déjà ancrées restent valides.

### Surveillance du contrat

Toutes les `REGISTRY_WATCH_MINUTES` (5 par défaut), les workers lisent les événements du contrat depuis `KLIO_REGISTRY_FROM_BLOCK`. Un curseur gardé dans Redis évite de relire les mêmes blocs. Les alertes passent par le webhook sécurité et sont inscrites au journal d'audit :

| Alerte | Cause | Réaction |
|---|---|---|
| `registry.foreign_anchorer` | Racine publiée par une adresse qui n'est ni Klio, ni une instance de `KLIO_TRUSTED_ANCHORERS` | Le multisig révoque l'adresse (`admin revoke`), puis on cherche comment elle a été autorisée |
| `registry.unknown_root` | La clé de Klio a publié une racine absente de sa base | Clé compromise : rotation immédiate |
| `registry.roles_changed` | `AnchorerUpdated`, `OwnershipTransferStarted` ou `OwnershipTransferred` | Vérifier que le changement était prévu |
| `registry.anchorer_revoked` | La clé de ce serveur n'est plus autorisée (alerte unique) | Les ancrages échouent : terminer la rotation |

`GET /api/security/registry` donne l'owner, l'owner en attente, l'état de la clé du serveur, `ownerIsHotKey` (vrai si l'owner est la clé du serveur, à corriger en production) et le dernier bloc surveillé. `POST /api/security/registry/watch` lance une vérification immédiate.

### Déployer le contrat

```bash
./hh.sh test                                   # tests Solidity + compatibilité TS/contrat
./hh.sh node                                   # nœud local (autre terminal)
./hh.sh all --key 0x<clé>                      # compile + déploie sur ANCHOR_CHAIN
./hh.sh deploy --key 0x<clé> --chain baseSepolia --rpc-url https://sepolia.base.org
```

Reporte ensuite l'adresse dans `KLIO_REGISTRY_ADDRESS` et le bloc dans `KLIO_REGISTRY_FROM_BLOCK`, puis configure le signataire du serveur (voir ci-dessous). Le compte d'ancrage a besoin d'un peu de gas : sur un L2 (Base, Optimism, Arbitrum), un lot horaire coûte quelques centimes. `KLIO_REGISTRY_ADMIN_KEY` est encore accepté comme ancien nom de `KLIO_ANCHOR_KEY`.

## Protection anti-phishing

### Au moment du clic

Un lien sain à l'envoi peut devenir malveillant deux heures plus tard. Chaque clic humain sur un lien court ou un lien protégé `/s/…` déclenche donc une analyse de la destination. Le verdict est mis en cache (`SCAN_CACHE_TTL_MINUTES`), et une analyse non encore faite est bornée à `CLICK_SCAN_TIMEOUT_MS`.

| Verdict | Score | Effet |
|---|---|---|
| `ALLOW` | < `RISK_WARN_SCORE` (30) | Redirection normale |
| `WARN` | ≥ 30 | Page d'avertissement ; « Continuer quand même » (jeton signé, 15 min) compte le clic et lève une alerte `threat.bypassed` |
| `BLOCK` | ≥ `RISK_BLOCK_SCORE` (70), ou preuve directe | Page de blocage (403). Le lien court passe en `BLOCKED`, avec un webhook `link.blocked` et une alerte |

**Politique par workspace** (`klio-knowledge/decisions/ADR-007`) : `PUT /api/workspace/security-policy { mode, protectedDomains, allowlist, blocklist }`.

| Mode | Effet |
|---|---|
| `OFF` | Aucune analyse au clic |
| `MONITOR` | Analyse et journal (action `MONITORED`) ; le visiteur n'est jamais arrêté, le lien jamais bloqué |
| `PROTECT` | Le comportement ci-dessus |
| `STRICT` | Tout avertissement devient un blocage, et une analyse incomplète bloque |

- Sans politique enregistrée, un workspace suit le serveur : `PROTECT` si `CLICK_PROTECTION=true`, sinon `OFF`.
- Un lien peut avoir son propre mode (`securityMode`, `null` pour suivre le workspace).
- Changer un mode demande le rôle `ADMIN` et laisse une entrée d'audit `policy.changed`.
- `allowlist` coupe les heuristiques, jamais les flux de menaces. `blocklist` bloque, sous-domaines compris.
- Les liens protégés `/s/…` suivent le réglage du serveur.

Signaux utilisés pour le score :

| Source | Signaux |
|---|---|
| Flux de menaces | OpenPhish (texte, synchronisé toutes les 30 min), URLhaus (clé gratuite), Google Safe Browsing, liste noire locale : **blocage direct** |
| Imitation de domaine | Homographes (`entrepr1se.fr`, cyrillique `еntreprise.fr`), mélange d'alphabets, fautes de frappe (distance de Damerau-Levenshtein), extension changée (`entreprise.com`), marque en sous-domaine (`entreprise.fr.connexion.com`) ou dans le nom |
| Âge du domaine | RDAP : créé il y a moins de 7 jours (+45), moins de 30 jours (+25) |
| Redirections | Chaîne longue, raccourcisseur imbriqué, site externe qui renvoie vers le réseau interne |
| URL | `identifiants@` avant le domaine, adresse IP, port inhabituel, http |

Par défaut (`RESOLVE_REDIRECTS=shorteners`), Klio ne suit les redirections à l'avance que pour les raccourcisseurs connus. Suivre n'importe quelle URL consommerait les liens à usage unique (connexion magique, confirmation d'inscription) avant l'employé. Le vérificateur, lui, suit toujours la chaîne, puisqu'on lui demande explicitement d'analyser un lien.

### Réécriture des liens dans les e-mails (Postfix)

`scripts/klio-mail.ts filter` est un filtre de contenu Postfix (« simple content filter » de FILTER_README). Il remplace chaque lien externe par `https://klio…/s/<jeton>`. Le jeton contient l'URL signée : rien n'est stocké à la réécriture, et tout se décide au clic. Les liens des domaines de `PROTECTED_DOMAINS` et `REWRITE_SKIP_DOMAINS` ne sont pas réécrits. Les pièces jointes ne sont pas modifiées.

```
# /etc/postfix/master.cf
smtp      inet  n  -  n  -  -  smtpd
  -o content_filter=klio:dummy
klio      unix  -  n  n  -  10  pipe
  flags=Rq user=klio null_sender=
  argv=/usr/local/bin/bun /opt/klio/scripts/klio-mail.ts filter -f ${sender} -- ${recipient}
```

Variables du script : `KLIO_URL`, `KLIO_API_KEY` (= `ADMIN_API_KEY`), `KLIO_ON_ERROR=deliver|tempfail`. Avec `deliver` (défaut), si Klio est en panne, le message part sans réécriture. Avec `tempfail`, Postfix le garde et réessaie. Le filtre doit passer **après** la vérification SPF/DKIM/DMARC, puisque modifier le corps invalide la signature DKIM d'origine. Pour Microsoft 365 ou Google Workspace, ce même Postfix peut servir de passerelle entrante (connecteur vers un « smart host »). Un module natif Gmail ou Outlook n'est pas fourni.

### Module rspamd

Pour les serveurs qui utilisent déjà rspamd, `integrations/rspamd/klio.lua` analyse les liens de chaque message entrant. Il les envoie en un seul appel à `POST /api/check/batch`, qui suit les redirections seulement pour les raccourcisseurs et utilise le cache de verdicts.

| Symbole | Score par défaut | Signification |
|---|---|---|
| `KLIO_URL_BLOCK` | 12 | Au moins un lien bloqué (flux de menaces, liste noire, imitation critique). Option `action_on_block` : `reject`, `add header` (quarantaine), `rewrite subject`… |
| `KLIO_URL_WARN` | 4 | Au moins un lien suspect |
| `KLIO_FAIL` | 0 | Klio injoignable : le message passe normalement |
| `KLIO_REWRITTEN` | 0 | Avec `rewrite = true`, liens remplacés par des liens protégés `/s/…`. La réécriture est faite par `/api/mail/rewrite`, puis rspamd remplace le corps (proxy ou milter) |

```bash
cp integrations/rspamd/klio.lua /etc/rspamd/lua.local.d/klio.lua
cat integrations/rspamd/klio.conf.example >> /etc/rspamd/rspamd.conf.local   # url, api_key, skip_domains…
rspamadm configtest && systemctl reload rspamd
```

Les messages des utilisateurs authentifiés (sortants) ne sont pas analysés, sauf avec `check_outbound = true`. Comme le filtre Postfix, la réécriture doit passer après la vérification DKIM.

### Vérificateur `verif@`

L'employé transfère un e-mail suspect à `verif@entreprise.fr`. Klio en extrait les liens (liens protégés `/s/` décodés, messages transférés compris) et suit chaque chaîne de redirections. Il calcule ensuite le score, prend une capture d'écran via Gotenberg, un Chromium isolé dans son conteneur, puis répond à l'expéditeur.

```
# /etc/aliases
verif: "|/usr/local/bin/bun /opt/klio/scripts/klio-mail.ts check"
```

Klio ne répond qu'aux domaines de `CHECK_MAIL_ALLOWED_DOMAINS` (par défaut `PROTECTED_DOMAINS`), jamais aux réponses automatiques ni à lui-même. Les captures nécessitent `docker compose --profile screenshots up -d gotenberg` et `SCREENSHOT_URL=http://127.0.0.1:3001`. L'API `POST /api/check` donne le même résultat sans passer par l'e-mail.

### Campagnes de sensibilisation

Ce sont des exercices de phishing simulé. Le lien de chaque destinataire (`/p/<jeton>`) mène à une page de formation, ou à `trainingUrl`. **Aucun identifiant n'est jamais demandé ni collecté.** Garde-fous :

- `authorizedBy` (qui a autorisé l'exercice) et `employeesInformedAt` (date d'information des employés, dans les 12 derniers mois) sont obligatoires. En France, un tel dispositif doit être annoncé et proportionné, et le CSE consulté.
- Les résultats sont `anonymized` par défaut : l'API ne donne que des taux par service, jamais de résultat nominatif.
- Les e-mails portent l'en-tête `X-Klio-Simulation` pour que le serveur mail les laisse passer. Les ouvertures et clics des robots (passerelles qui pré-ouvrent les liens) sont ignorés.
- Transférer l'e-mail d'exercice à `verif@` compte comme un **signalement**, c'est-à-dire le bon réflexe, et la réponse le confirme.

```bash
curl -X POST $KLIO/api/campaigns -H "authorization: Bearer $KEY" -H 'content-type: application/json' -d '{
  "name": "Colis T1", "subject": "Votre colis est en attente", "fromName": "Service livraison",
  "fromEmail": "livraison@exercice.entreprise.fr",
  "html": "<p>Bonjour {{firstName}}, <a href=\"{{link}}\">suivre le colis</a></p>{{trackingPixel}}",
  "authorizedBy": "Direction / RSSI", "employeesInformedAt": "2026-11-01T00:00:00Z" }'
# puis POST /api/campaigns/:id/targets {"targets":[{"email":…,"firstName":…,"department":…}]}
# puis POST /api/campaigns/:id/launch   (envoi limité à MAIL_RATE_PER_MINUTE)
```

### Protéger Klio lui-même

Un raccourcisseur finit toujours par servir à masquer du phishing. Klio se protège de quatre façons :
- Il analyse chaque destination à la création : une destination bloquée est refusée avec l'erreur `UNSAFE_URL`.
- Il revérifie les liens actifs toutes les `LINK_RESCAN_HOURS`.
- Il bloque au clic un lien devenu dangereux.
- Il accepte les signalements publics (`POST /:code/report`, un par visiteur). Chaque signalement relance une analyse, et au-delà de `ABUSE_REPORT_THRESHOLD` signalants le lien est bloqué en attendant une revue.

Un lien bloqué se débloque avec `PATCH /api/links/:ref {"status":"ACTIVE"}`. Si sa destination est toujours listée, le prochain clic le rebloque.

Alertes pour l'équipe sécurité : `SECURITY_WEBHOOK_URL` reçoit `threat.blocked`, `threat.bypassed`, `link.blocked`, `abuse.reported` et `campaign.reported`, signés comme les webhooks (Standard Webhooks, secret `whsec_…`).

## Tests

```bash
bun test                     # unitaires (et intégration si TEST_DATABASE_URL est défini)
TEST_DATABASE_URL=postgresql://klio:klio@127.0.0.1:5432/klio_test bun test   # base dédiée, vidée à chaque exécution
bun run test:contracts       # contrat (Hardhat)
bun run typecheck
```

## Règles de détection

Les listes et poids des heuristiques ne sont pas dans le code (ADR-009, ADR-010 dans la mémoire du projet). Ils sont en base, dans la table `DetectionRules`, et se modifient depuis la console (**Security → Detection rules**) ou par l'API, sans redéploiement : chaque processus les relit en 30 s au plus.

- **Règles communes** : posées par la migration `20261215190000_detection_rules`, modifiables par un administrateur de la plateforme (`PUT /api/platform/detection-rules`).
- **Règles du workspace** : ses propres marques, mots d'hameçonnage, extensions et poids, ajoutés aux règles communes sans les modifier ; rôle `ADMIN` (`PUT /api/workspace/detection-rules`).
- **Lecture** : `GET /api/workspace/detection-rules` renvoie les deux.

| Champ | Contenu |
|---|---|
| `brands` | Marques très imitées (mot cherché → domaines officiels), détectées sans `PROTECTED_DOMAINS` |
| `phishingWords`, `riskySuffixes` | Mots d'hameçonnage, extensions jetables |
| `confusables` | Caractères trompeurs (homographes) |
| `shorteners` | Raccourcisseurs suivis avec `RESOLVE_REDIRECTS=shorteners` |
| `networks` | Fragments de noms d'opérateurs : hébergeurs (clics automatiques), mobiles |
| `scores`, `limits` | Poids de chaque indice et seuils (âge du domaine, sous-domaines…) |

Chaque modification est validée (un poids manquant ou hors de 0–100 est refusé avec le nom du champ) et inscrite au journal d'audit (`detection.changed`). Au démarrage, des règles communes absentes ou invalides arrêtent l'API.

## Déploiement (Render + Vercel)

- **Backend sur Render** : `render.yaml` (Render > New > Blueprint > ce dépôt) crée l'API (`klio-api`) et Redis (Key Value, `noeviction` pour BullMQ), en offre gratuite. PostgreSQL est chez Neon (projet `klio`, Frankfurt) : `DATABASE_URL` est demandée à la création, avec la chaîne directe (sans `-pooler`). L'image vient du `Dockerfile` : elle télécharge les bases DB-IP, puis `scripts/start.sh` applique les migrations et démarre l'API. Avec `RUN_WORKERS=true`, les workers tournent dans le même conteneur, sans seconde copie de la base de géolocalisation : environ 290 Mo sur 512.
  - **Secrets** : `IP_HASH_SECRET`, `ADMIN_API_KEY` et `METRICS_TOKEN` sont générés par Render dans le groupe `klio-secrets`. Rien à créer à la main, et rien dans GitHub.
  - **Rien d'obligatoire à saisir** : `PUBLIC_BASE_URL` vaut `https://klio-api.onrender.com` dans le blueprint. À changer si ce nom est pris ou pour ton domaine de liens. Facultatifs : `SMTP_URL` et `MAIL_FROM` (port **2525** : l'offre gratuite de Render bloque 25, 465 et 587), `PROTECTED_DOMAINS`, `URLHAUS_AUTH_KEY`, `SAFE_BROWSING_API_KEY`.
  - **Premier compte** : ouvrir la console, puis « Set up Klio » avec l'`ADMIN_API_KEY` lue dans le tableau de bord Render.
  - **Déploiements** : `autoDeployTrigger: checksPass` ne déploie un push sur `main` qu'après une CI GitHub au vert.
  - **Limites de l'offre gratuite** :
    - le service s'endort après 15 min sans trafic, et le premier clic qui suit attend son réveil (environ une minute) ;
    - Neon gratuit : 0,5 Go, et la base se met en veille après 5 min d'inactivité (réveil en moins d'une seconde).
  - **Passer en payant** : API `starter`, et un service `worker` séparé (`RUN_WORKERS=false`). Les commentaires de `render.yaml` décrivent la marche à suivre.
- **Console sur Vercel** : voir le README de klio-web (`vercel.json` relaie `/api` vers `klio-api.onrender.com`).
- **GitHub** : la CI n'a besoin d'aucun secret (base et Redis jetables).

## En production

- **Traces OpenTelemetry** : avec `OTEL_EXPORTER_OTLP_ENDPOINT` (OTLP/HTTP), l'API et les workers envoient un span par requête et par tâche, avec les requêtes SQL paramétrées en dessous. Jeton du collecteur dans `OTEL_EXPORTER_OTLP_HEADERS`. Ni IP, ni URL réelle, ni message d'erreur. Essai local : `docker run -p 127.0.0.1:16686:16686 -p 127.0.0.1:4318:4318 jaegertracing/all-in-one`, puis `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318` et http://127.0.0.1:16686.
- **Métriques Prometheus** : avec `METRICS_TOKEN`, l'API expose `GET /metrics` (`Authorization: Bearer <jeton>`). On y trouve les requêtes par route et statut, les durées, les visites de liens par statut, les décisions de sécurité et la mémoire. Les workers exposent les leurs (livraisons de webhooks) sur `WORKERS_METRICS_PORT`, avec le même jeton.
- **CI** : `.github/workflows/ci.yml` lance migrations, contrôle schéma/migrations, `typecheck`, tests (avec PostgreSQL et Redis) et tests du contrat.

- Définis `IP_HASH_SECRET`, `ADMIN_API_KEY` et `TRUST_PROXY` (derrière un proxy, sinon toutes les IP seront celles du proxy).
  - Si le dernier saut de `X-Forwarded-For` est une IP interne (Render), définis aussi `CLIENT_IP_HEADER` avec l'en-tête du proxy de bord, par ex. `cf-connecting-ip`. Sinon, la géolocalisation, les visiteurs uniques et les limites par IP sont faux. Ne le fais que si le service n'est joignable qu'à travers ce proxy.
- **Géolocalisation** : `bun run geo:download` remplit `data/geo/`, puis `GEO_PROVIDER=maxmind`, `GEOIP_DB_PATH=data/geo/dbip-city-lite.mmdb`, `GEOIP_ASN_DB_PATH=data/geo/dbip-asn-lite.mmdb`. À relancer chaque mois. DB-IP Lite se télécharge sans compte (CC BY 4.0). Deux bases gratuites s'y ajoutent si leurs identifiants sont posés : GeoLite2 (`MAXMIND_ACCOUNT_ID`, `MAXMIND_LICENSE_KEY`) et IP2Location LITE (`IP2LOCATION_TOKEN`). Klio combine celles qui sont présentes et note pour chaque clic le risque que la ville soit fausse (`cityRisk`). Sur Render, mettre ces variables dans un fichier secret `geo.env`. La console crédite les bases utilisées.
- **Lieux à QR code** : `/api/qr-places` (position réelle), un lien par lieu (`qrPlaceId`), et `/api/qr-places/accuracy` : écart mesuré entre chaque base et le lieu réel.
  - ip-api.com (`GEO_PROVIDER=ipapi`) est limité à 45 requêtes/min, interdit en usage commercial, reçoit les IP de tes visiteurs et ne tourne que dans les workers. La base locale permet aussi le routage par pays dès la redirection.
  - Derrière Cloudflare, CloudFront ou Vercel avec `TRUST_PROXY` actif, le pays donné par le CDN (`CF-IPCountry`…) sert de secours.
  - En développement (`NODE_ENV=development`), un clic depuis la machine ou le réseau local (127.0.0.1, 192.168.x) est géolocalisé sur l'adresse publique de la machine. Sans cela aucun pays n'apparaît en local.
  - Un clic venant d'un centre de données (AWS, Azure, Google Cloud, Proofpoint, Mimecast…) est marqué robot : ce sont les scanners de liens des messageries. Il reste dans le journal (`includeBots=true`).
- `IP_STORAGE=anonymized` (défaut) suffit pour la géolocalisation et les visiteurs uniques, et limite les données personnelles (RGPD).
- Renseigne `PROTECTED_DOMAINS` (tous les domaines de l'organisation) et, si possible, `URLHAUS_AUTH_KEY` et `SAFE_BROWSING_API_KEY`. Les workers synchronisent les flux de menaces : sans worker, l'analyse n'utilise que les heuristiques.
- `SCAN_FAIL_MODE=warn` avertit quand une source ne répond pas à temps. C'est plus prudent, mais plus bruyant.
- L'owner du contrat est un Safe multisig, et le serveur n'a que le rôle d'ancrage, idéalement via un KMS. Configure `SECURITY_WEBHOOK_URL` pour recevoir les alertes de surveillance du contrat.
- Lance l'API et les workers comme deux processus séparés. Les workers peuvent être répliqués : l'ancrage tourne avec une concurrence de 1.
