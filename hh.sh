#!/usr/bin/env bash
# Raccourcis Hardhat pour le contrat KlioRegistry.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'EOF'
Usage:
  ./hh.sh compile                                   Compile les contrats
  ./hh.sh test                                      Tests Solidity + TypeScript du contrat
  ./hh.sh node                                      Nœud Hardhat local (http://127.0.0.1:8545)
  ./hh.sh deploy --key <PRIVATE_KEY> [--rpc-url <URL>] [--chain <nom>]
  ./hh.sh all    --key <PRIVATE_KEY> [--rpc-url <URL>] [--chain <nom>]   compile + deploy
  ./hh.sh admin  <commande> [args] [--send]        Rôles du contrat (status, rotate, revoke…)

Déploiement : --key est la clé qui paie (KLIO_DEPLOYER_KEY). L'owner vient de
KLIO_REGISTRY_OWNER (Safe multisig), l'anchorer de KLIO_ANCHOR_ADDRESS / KLIO_ANCHOR_KEY.

Chaînes : hardhat (défaut), sepolia, base, baseSepolia, optimism, optimismSepolia,
          arbitrum, arbitrumSepolia, polygon, polygonAmoy
L'URL et la chaîne peuvent aussi venir de ANCHOR_RPC_URL / ANCHOR_CHAIN.
EOF
}

[[ $# -lt 1 ]] && { usage; exit 1; }

COMMAND="$1"
shift || true

if [[ "$COMMAND" == "admin" ]]; then
  exec bun run scripts/registry-admin.ts "$@"
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --key) export KLIO_DEPLOYER_KEY="${2:-}"; shift 2 ;;
    --rpc-url) export ANCHOR_RPC_URL="${2:-}"; shift 2 ;;
    --chain) export ANCHOR_CHAIN="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Option inconnue : $1"; usage; exit 1 ;;
  esac
done

deploy() {
  if [[ -z "${KLIO_DEPLOYER_KEY:-}${KLIO_REGISTRY_ADMIN_KEY:-}" ]]; then
    echo "Clé manquante : --key ou KLIO_DEPLOYER_KEY."
    exit 1
  fi
  bun run hh:deploy
}

case "$COMMAND" in
  compile) npx hardhat compile ;;
  test) npx hardhat test ;;
  node) npx hardhat node ;;
  deploy) deploy ;;
  all) npx hardhat compile && deploy ;;
  -h|--help|help) usage ;;
  *) echo "Commande inconnue : $COMMAND"; usage; exit 1 ;;
esac
