#!/usr/bin/env bash
set -euo pipefail

cargo_args=()
test_args=()
forward_test_args=false
has_ignore_option=false
for arg in "$@"; do
  if [[ "$arg" == -- ]]; then
    forward_test_args=true
  elif [[ "$arg" == --include-ignored || "$arg" == --ignored ]]; then
    has_ignore_option=true
    test_args+=("$arg")
  elif "$forward_test_args"; then
    test_args+=("$arg")
  else
    cargo_args+=("$arg")
  fi
done
if ! "$has_ignore_option"; then
  test_args+=(--include-ignored)
fi

if ! docker compose exec -T db pg_isready >/dev/null 2>&1; then
  docker compose up -d db
  for _ in $(seq 1 20); do
    if docker compose exec -T db pg_isready >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

PG_USER=$(docker compose exec -T db printenv POSTGRES_USER 2>/dev/null || echo postgres)
TMP_DB="techtracker_test_$$"

cleanup() {
  docker compose exec -T db psql -U "$PG_USER" -d postgres -c "DROP DATABASE IF EXISTS ${TMP_DB};" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker compose exec -T db psql -U "$PG_USER" -d postgres -c "DROP DATABASE IF EXISTS ${TMP_DB};" >/dev/null
docker compose exec -T db psql -U "$PG_USER" -d postgres -c "CREATE DATABASE ${TMP_DB};" >/dev/null

TEST_DB_URL=$(python3 - "$TMP_DB" <<'PY'
import sys
from urllib.parse import urlparse, urlunparse
db_name = sys.argv[1]
with open(".env") as f:
    for line in f:
        if line.startswith("DATABASE_URL="):
            raw = line.split("=", 1)[1].strip().strip('"').strip("'")
            p = urlparse(raw)
            print(urlunparse(p._replace(path="/" + db_name)))
            break
PY
)

DATABASE_URL="$TEST_DB_URL" npx prisma db push --skip-generate
DATABASE_URL="$TEST_DB_URL" npm run db:post-push
(cd backend && DATABASE_URL="$TEST_DB_URL" cargo test "${cargo_args[@]}" -- "${test_args[@]}")
