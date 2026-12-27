# Image unique pour l'API et les workers (Render : runtime Docker).
FROM oven/bun:1.4.5 AS app
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY prisma ./prisma
RUN bunx prisma generate

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts

# Bases d'adresses IP, rafraîchies à chaque déploiement. DB-IP Lite sans compte ; GeoLite2 et
# IP2Location LITE si le fichier secret `geo.env` existe (Render : Environment → Secret Files). Monté
# seulement pendant cette étape : les identifiants ne restent pas dans l'image.
# En cas d'échec de DB-IP, l'API démarre quand même : régler alors GEO_PROVIDER=none.
RUN --mount=type=secret,id=geo_env,dst=/etc/secrets/geo.env \
    mkdir -p data/geo && (bun run scripts/geo-download.ts /etc/secrets/geo.env || echo "geo download incomplete")

ENV NODE_ENV=production HOST=0.0.0.0
EXPOSE 3000
# Migrations, puis API (et workers si RUN_WORKERS=true) : voir scripts/start.sh.
CMD ["sh", "scripts/start.sh"]
