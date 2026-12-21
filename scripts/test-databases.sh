#!/usr/bin/env bash
# Database gate tests against real, throwaway Postgres servers in Docker:
# a Postgres 17 and a Postgres 18 server for customer databases, a Postgres
# server for the app's own tables (migrated with Prisma), and the backup job
# image built from infra/database-jobs. The database API runs from its own
# source. Everything is removed afterwards.
#
#   bun run test:databases
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
RUN="dbtest-$$"
NETWORK="$RUN-net"
PASSWORD=$(openssl rand -hex 16)

cleanup() {
  docker rm -f "$RUN-pg17" "$RUN-pg18" "$RUN-main" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create "$NETWORK" >/dev/null
cargo build -q --manifest-path "$ROOT/Cargo.toml" -p multivrs-data-api

start() {
  # $1 name, $2 image; statement tracking on, as on the real servers.
  docker run -d --name "$RUN-$1" --network "$NETWORK" --network-alias "$1" \
    -e POSTGRES_PASSWORD="$PASSWORD" -p 127.0.0.1::5432 "$2" \
    -c shared_preload_libraries=pg_stat_statements >/dev/null
}
start pg17 postgres:17-alpine
start pg18 postgres:18-alpine
start main postgres:17-alpine

port() { docker port "$RUN-$1" 5432/tcp | head -n 1 | sed 's/.*://'; }
ready() {
  for _ in $(seq 1 60); do
    docker exec "$RUN-$1" pg_isready -U postgres -q 2>/dev/null &&
      docker exec "$RUN-$1" psql -U postgres -Atqc 'select 1' >/dev/null 2>&1 &&
      return 0
    sleep 1
  done
  echo "$1 did not start" >&2
  return 1
}
ready pg17
ready pg18
ready main

MAIN_URL="postgresql://postgres:$PASSWORD@127.0.0.1:$(port main)/postgres?sslmode=disable"

# The app's tables, from its real migrations. Both URLs are set, so nothing
# falls back to an env file's database.
(
  cd "$ROOT/apps/web"
  DATABASE_URL="$MAIN_URL" DIRECT_URL="$MAIN_URL" \
    bunx prisma migrate deploy >/dev/null
)

docker build -q -t "$RUN-jobs" "$ROOT/infra/database-jobs" >/dev/null
# The same job on Postgres 17 tools, to prove a failed dump leaves nothing.
OLD_TOOLS=$(mktemp -d)
sed 's/^FROM postgres:18-alpine/FROM postgres:17-alpine/' \
  "$ROOT/infra/database-jobs/Dockerfile" >"$OLD_TOOLS/Dockerfile"
cp "$ROOT/infra/database-jobs/jobs.sh" "$OLD_TOOLS/jobs.sh"
docker build -q -t "$RUN-jobs-pg17-tools" "$OLD_TOOLS" >/dev/null
rm -rf "$OLD_TOOLS"

cleanup_images() {
  cleanup
  docker rmi -f "$RUN-jobs" "$RUN-jobs-pg17-tools" >/dev/null 2>&1 || true
}
trap cleanup_images EXIT

cd "$ROOT"
DATABASES_TEST=1 \
  DATABASES_TEST_PASSWORD="$PASSWORD" \
  DATABASES_TEST_PG17_PORT="$(port pg17)" \
  DATABASES_TEST_PG18_PORT="$(port pg18)" \
  DATABASES_TEST_NETWORK="$NETWORK" \
  DATABASES_TEST_API_BINARY="$ROOT/target/debug/multivrs-data-api" \
  DATABASES_TEST_JOBS_IMAGE="$RUN-jobs" \
  DATABASES_TEST_OLD_JOBS_IMAGE="$RUN-jobs-pg17-tools" \
  DATABASES_ADMIN_URL="postgresql://postgres:$PASSWORD@127.0.0.1:$(port pg18)/postgres?sslmode=disable" \
  DATABASES_ADMIN_VERSION=18 \
  DATABASE_URL="$MAIN_URL" \
  DIRECT_URL="$MAIN_URL" \
  bun test --timeout 60000 ./test/databases "$@"
