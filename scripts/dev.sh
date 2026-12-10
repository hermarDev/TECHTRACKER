#!/usr/bin/env bash
# Start Postgres (Docker) + Rust backend + Next.js dev server. Ctrl+C stops backend and web.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

for cmd in docker cargo npm; do
  command -v "$cmd" >/dev/null || { echo "Missing required command: $cmd" >&2; exit 1; }
done

BACKEND_PID=""
WEB_PID=""

cleanup() {
  trap - INT TERM EXIT
  for pid in $BACKEND_PID $WEB_PID; do
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  echo "Stopped web and backend. Postgres is still running (stop with: npm run dev:stop)."
}
trap cleanup INT TERM EXIT

docker compose up -d --wait db

(cd "$ROOT_DIR/backend" && exec cargo run) &
BACKEND_PID=$!
npm run dev &
WEB_PID=$!

wait -n "$BACKEND_PID" "$WEB_PID"
