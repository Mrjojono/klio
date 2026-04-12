#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'EOF'
Usage:
  ./hh.sh compile
  ./hh.sh node
  ./hh.sh deploy --key <PRIVATE_KEY> [--rpc-url <RPC_URL>]
  ./hh.sh op-tx
  ./hh.sh all --key <PRIVATE_KEY> [--rpc-url <RPC_URL>]

Examples:
  ./hh.sh compile
  ./hh.sh node
  ./hh.sh deploy --key 0xabc...
  ./hh.sh deploy --key 0xabc... --rpc-url http://127.0.0.1:8545
  ./hh.sh op-tx
EOF
}


if [[ $# -lt 1 ]]; then
  usage
  exit 1
fi

COMMAND="$1"
shift || true

PRIVATE_KEY="${LINKPULSE_REGISTRY_ADMIN_KEY:-}"
RPC_URL="${HARDHAT_RPC_URL:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --key)
      PRIVATE_KEY="${2:-}"
      shift 2
      ;;
    --rpc-url)
      RPC_URL="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1"
      usage
      exit 1
      ;;
  esac
done

run_compile() {
  bun run hh:compile
}

run_node() {
  bun run hh:node
}

run_deploy() {
  if [[ -z "$PRIVATE_KEY" ]]; then
    echo "Missing --key (or LINKPULSE_REGISTRY_ADMIN_KEY env var)."
    exit 1
  fi

  export LINKPULSE_REGISTRY_ADMIN_KEY="$PRIVATE_KEY"
  if [[ -n "$RPC_URL" ]]; then
    export HARDHAT_RPC_URL="$RPC_URL"
  fi

  bun run hh:deploy
}

run_op_tx() {
  bun run scripts/send-op-tx.ts
}

case "$COMMAND" in
  compile)
    run_compile
    ;;
  node)
    run_node
    ;;
  deploy)
    run_deploy
    ;;
  op-tx)
    run_op_tx
    ;;
  all)
    run_compile
    run_deploy
    ;;
  -h|--help|help)
    usage
    ;;
  *)
    echo "Unknown command: $COMMAND"
    usage
    exit 1
    ;;
esac
