#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

COMMAND="${1:-up}"

case "$COMMAND" in
  build)
    exec docker compose build
    ;;
  run|up)
    exec docker compose up --build
    ;;
  down)
    exec docker compose down
    ;;
  logs)
    exec docker compose logs --follow
    ;;
  *)
    echo "Usage: $0 [up|run|build|down|logs]" >&2
    exit 2
    ;;
esac
