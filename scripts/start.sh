#!/bin/sh
# Démarrage en conteneur : migrations, puis l'API. Avec RUN_WORKERS=true (offre gratuite
# de Render, sans service worker), les workers tournent dans le même conteneur.
set -e
bunx prisma migrate deploy
if [ "$RUN_WORKERS" = "true" ]; then
    # La redirection géolocalise déjà avec la base locale : les workers n'en chargent pas
    # une seconde copie (~135 Mo), pour tenir dans 512 Mo.
    GEO_PROVIDER=none bun run src/workers.ts &
fi
exec bun run src/server.ts
