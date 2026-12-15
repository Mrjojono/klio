# Image unique pour l'API et les workers (Render : runtime Docker).
FROM oven/bun:1.4.5 AS app
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY prisma ./prisma
RUN bunx prisma generate

COPY tsconfig.json ./
# Données de détection (ADR-009) : lues au démarrage, remplaçables par DETECTION_RULES_FILE.
COPY config ./config
COPY src ./src
COPY scripts ./scripts

# Bases de géolocalisation DB-IP Lite (CC BY 4.0), rafraîchies à chaque déploiement.
# En cas d'échec, l'API démarre quand même : régler alors GEO_PROVIDER=none.
RUN mkdir -p data/geo && (bun run scripts/geo-download.ts || echo "geo download failed")

ENV NODE_ENV=production HOST=0.0.0.0
EXPOSE 3000
# Migrations, puis API (et workers si RUN_WORKERS=true) : voir scripts/start.sh.
CMD ["sh", "scripts/start.sh"]
