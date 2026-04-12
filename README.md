# Klio

Klio est une API de gestion de liens de redirection avec traçabilité des clics, traitement asynchrone (BullMQ/Redis), webhooks et ancrage d’empreintes de traces sur contrat EVM.

## Objectif produit

Klio permet de:
- créer et gérer des liens courts;
- suivre les clics (IP, user-agent, referer, géolocalisation asynchrone);
- exposer des statistiques de performance;
- notifier des systèmes tiers via webhooks;
- ancrer une empreinte cryptographique d’un snapshot de trace sur blockchain.

## Stack

- Runtime: Bun
- API: Fastify + Zod
- Base de données: PostgreSQL + Prisma
- Queue: BullMQ + Redis
- Smart contracts: Hardhat + Viem

## Prérequis

- Bun
- Docker (PostgreSQL + Redis)
- Node.js (utilisé par Hardhat)

## Variables d’environnement

Configurer au minimum:

```bash
DATABASE_URL=postgresql://...
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
PORT=3000
PUBLIC_BASE_URL=http://127.0.0.1:3000
HARDHAT_RPC_URL=http://127.0.0.1:8545
LINKPULSE_REGISTRY_ADDRESS=0x...
LINKPULSE_REGISTRY_ADMIN_KEY=0x...
```

## Démarrage rapide

1. Installer les dépendances

```bash
bun install
```

2. Lancer l’infra locale

```bash
docker compose up -d
```

3. Générer Prisma et migrer

```bash
bun run db:generate
bun run db:migrate
```

4. Lancer l’API

```bash
bun run dev
```

5. Lancer les workers (dans un autre terminal)

```bash
bun run dev:workers
```

## Commandes utiles

```bash
# Tests
bun test
bun test --watch

# Type-check
bunx tsc --noEmit

# Prisma Studio
bun run db:studio
```

## Contrat et déploiement (Bun + Hardhat)

Le script CLI `hh.sh` simplifie le workflow:

```bash
./hh.sh compile
./hh.sh node
./hh.sh deploy --key <PRIVATE_KEY> [--rpc-url <RPC_URL>]
./hh.sh op-tx
./hh.sh all --key <PRIVATE_KEY> [--rpc-url <RPC_URL>]
```

Équivalent via scripts Bun:

```bash
bun run hh:compile
bun run hh:node
LINKPULSE_REGISTRY_ADMIN_KEY=0x... bun run hh:deploy
```

## Endpoints principaux

### Liens

- `POST /links` créer un lien
- `GET /links` lister les liens
- `GET /links/:code` récupérer un lien par code
- `PATCH /links/:id` modifier un lien
- `PATCH /links/:id/status` changer le statut
- `DELETE /links/:id` supprimer un lien
- `GET /:code` redirection + enregistrement du clic
- `GET /links/:code/qr` QR code du lien
- `POST /links/:code/anchor` ancrer le snapshot de trace sur contrat
- `GET /links/:id/stats?webhookLimit=10` stats complètes (clics + webhooks)

### Webhooks

- `PUT /links/:id/webhook` configurer webhook URL + secret
- `DELETE /links/:id/webhook` désactiver webhook
- `GET /links/:id/webhooks/deliveries?limit=20` consulter les livraisons

### Tasks

- `POST /tasks`
- `GET /tasks`
- `GET /tasks/:id`
- `DELETE /tasks/:id`

## Notes opérationnelles

- Le suivi clic est persistant: chaque hit de `GET /:code` crée un `ClickEvent`.
- Le geoloc/webhook/SSE est traité asynchronement par workers.
- Le job d’expiration tourne de façon répétée.
- L’ancrage fonctionne sans clic, mais il est recommandé d’avoir au moins un clic pour produire un snapshot métier pertinent.
