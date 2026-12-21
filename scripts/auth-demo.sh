#!/usr/bin/env bash
# Run the Auth demo locally: Postgres in Docker, the Auth service on :4400,
# the demo app on :3100 and the dashboard on :3000, connected to it. Sign-in
# codes are printed here instead of emailed. Ctrl-C stops everything; the Auth
# apps and users you made are still there next time.
#
#   bun run demo:auth            then open http://localhost:3100
#   bun run demo:auth --fresh    erase the local Auth data first
#
# To try Google or GitHub, add credentials to an app in the dashboard, under
# Methods.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
VOLUME="multivrs-auth-dev"
# One fixed name, so two databases can never open the same files.
NAME="multivrs-auth-dev-db"
# Local-only secrets, made on the first run. The data can't be read without them.
SECRETS="$ROOT/apps/auth/.env.local"
ENV_FILE="$ROOT/apps/auth-demo/.env.local"

# A clean shutdown, then Docker removes the container itself (--rm).
stop_database() {
  docker stop "$NAME" >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do
    docker container inspect "$NAME" >/dev/null 2>&1 || return 0
    sleep 0.5
  done
  echo "The last run's database, $NAME, won't stop. Remove it in Docker and try again." >&2
  return 1
}

# The dev servers run under `bun run`, so stop their children too.
stop_tree() {
  local child
  for child in $(pgrep -P "$1"); do stop_tree "$child"; done
  kill "$1" 2>/dev/null || true
}

cleanup() {
  trap - EXIT INT TERM
  local pid
  for pid in $(jobs -p); do stop_tree "$pid"; done
  stop_database || true
}

for port in 4400 3100 3000; do
  if lsof -ti "tcp:$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is in use. Stop whatever is running there and try again." >&2
    exit 1
  fi
done

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The ports are free, so a database still up was left by a run that was killed.
stop_database
if [ "${1:-}" = "--fresh" ]; then
  docker volume rm -f "$VOLUME" >/dev/null
  rm -f "$ENV_FILE"
fi
if ! grep -q '^AUTH_DEV_DB_PASSWORD=' "$SECRETS" 2>/dev/null; then
  # Anything left from lost secrets can't be read any more.
  docker volume rm -f "$VOLUME" >/dev/null
  (
    umask 077
    {
      echo "AUTH_DEV_DB_PASSWORD=$(openssl rand -hex 16)"
      echo "AUTH_ENCRYPTION_KEY=$(openssl rand -base64 32)"
      echo "AUTH_CODE_SECRET=$(openssl rand -hex 24)"
      echo "AUTH_ADMIN_TOKEN=$(openssl rand -hex 24)"
    } >>"$SECRETS"
  )
fi
set -a
# shellcheck disable=SC1090
. "$SECRETS"
set +a

docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD="$AUTH_DEV_DB_PASSWORD" \
  -v "$VOLUME:/var/lib/postgresql/data" -p 127.0.0.1::5432 postgres:17-alpine >/dev/null
sql() { docker exec "$NAME" psql -h 127.0.0.1 -U postgres -Atqc "$1"; }
for _ in $(seq 1 60); do
  sql 'select 1' >/dev/null 2>&1 && break
  sleep 1
done
DB_PORT=$(docker port "$NAME" 5432/tcp | head -n 1 | sed 's/.*://')

# The dashboard's own Google and GitHub apps, lent to development
# environments, unless apps/auth/.env.local names others.
for provider in GOOGLE GITHUB; do
  for field in ID SECRET; do
    name="AUTH_DEV_${provider}_CLIENT_$field"
    [ -n "${!name:-}" ] && continue
    value=$(cat "$ROOT/apps/web/.env" "$ROOT/apps/web/.env.local" 2>/dev/null |
      sed -nE "s/^${provider}_CLIENT_$field=[\"']?([^\"']*)[\"']?[[:space:]]*$/\1/p" | tail -n 1)
    export "$name=$value"
  done
done

cd "$ROOT"
cargo build -q -p multivrs-auth
DATABASE_URL="postgresql://postgres:$AUTH_DEV_DB_PASSWORD@127.0.0.1:$DB_PORT/postgres?sslmode=disable" \
AUTH_BASE_DOMAIN=auth.localhost \
AUTH_PUBLIC_SCHEME=http \
AUTH_PUBLIC_PORT=4400 \
AUTH_LISTEN=127.0.0.1:4400 \
AUTH_SHARED_ORIGIN=http://localhost:4400 \
RUST_LOG=warn,multivrs_auth::email=info \
  ./target/debug/multivrs-auth &
for _ in $(seq 1 60); do
  curl -sf http://127.0.0.1:4400/healthz >/dev/null && break
  sleep 0.5
done

# The demo's own Auth app, made once. Its keys go to a git-ignored env file;
# if that file is gone, the app gets a new secret key.
admin() {
  curl -sf -X POST "http://127.0.0.1:4400/admin$1" \
    -H "Authorization: Bearer $AUTH_ADMIN_TOKEN" -H 'content-type: application/json' -d "$2"
}
APP_ID=$(sql "select id from apps where slug = 'northwind'")
if [ -z "$APP_ID" ]; then
  CREATED=$(admin /apps '{"name":"Northwind","slug":"northwind","owner_account":"local","settings":{"methods":{"password":true,"email_code":true,"email_link":true,"passkey":true,"username":true},"allowed_redirect_urls":["http://localhost:3100/api/auth/callback","http://app.demo.localhost:3100/api/auth/callback","http://www.demo.localhost:3100/api/auth/callback"]}}')
elif ! grep -q "^MULTIVRS_AUTH_CLIENT_ID=$APP_ID$" "$ENV_FILE" 2>/dev/null; then
  CREATED=$(admin "/apps/$APP_ID/keys/secret" '{}')
else
  CREATED=""
fi
if [ -n "$CREATED" ]; then
  echo "$CREATED" | APP_ID="$APP_ID" ENV_FILE="$ENV_FILE" bun -e 'const made = await Bun.stdin.json();
    await Bun.write(process.env.ENV_FILE, `MULTIVRS_AUTH_ISSUER=http://northwind.auth.localhost:4400\nMULTIVRS_AUTH_CLIENT_ID=${made.client_id ?? process.env.APP_ID}\nMULTIVRS_AUTH_SECRET_KEY=${made.secret_key}\nMULTIVRS_AUTH_COOKIE_DOMAIN=demo.localhost\n`);'
fi

echo
echo "  Demo:          http://localhost:3100"
echo "  Shared login:  http://app.demo.localhost:3100 and http://www.demo.localhost:3100"
echo "  Dashboard:     http://localhost:3000 (Data, Auth)"
echo "  Hosted pages:  http://northwind.auth.localhost:4400/sign-in"
echo "  Google/GitHub: add http://localhost:4400/shared/google/callback (or github) there once"
echo "  Sign-in codes appear below as 'email (log transport)'."
echo

MULTIVRS_AUTH_API_URL=http://127.0.0.1:4400 MULTIVRS_AUTH_ADMIN_TOKEN="$AUTH_ADMIN_TOKEN" \
  bun run --cwd apps/web dev &
bun run --cwd apps/auth-demo dev &
# Waiting, not running in front, lets a stop signal through at once.
wait
