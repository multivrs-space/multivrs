#!/usr/bin/env bash
# Auth service tests against a throwaway Postgres 17 server in Docker. The
# tests start the service themselves, with a stand-in Google and GitHub and a
# local SMTP inbox, so nothing leaves this machine. Removed afterwards.
#
#   bun run test:auth
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
NAME="authtest-$$"
PASSWORD=$(openssl rand -hex 16)

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$NAME" -e POSTGRES_PASSWORD="$PASSWORD" -p 127.0.0.1::5432 postgres:17-alpine >/dev/null
for _ in $(seq 1 60); do
  docker exec "$NAME" pg_isready -U postgres -q 2>/dev/null &&
    docker exec "$NAME" psql -U postgres -Atqc 'select 1' >/dev/null 2>&1 && break
  sleep 1
done
PORT=$(docker port "$NAME" 5432/tcp | head -n 1 | sed 's/.*://')

cd "$ROOT"
AUTH_TEST_DATABASE_URL="postgresql://postgres:$PASSWORD@127.0.0.1:$PORT/postgres?sslmode=disable" \
  cargo test -p multivrs-auth "$@"
