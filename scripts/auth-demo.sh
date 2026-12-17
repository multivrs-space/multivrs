#!/usr/bin/env bash
# Run the Auth demo locally: a throwaway Postgres in Docker, the Auth service
# on :4400 and the demo app on :3100. Sign-in codes are printed here instead
# of emailed. Ctrl-C stops everything and removes the database.
#
#   bun run demo:auth      then open http://localhost:3100
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
NAME="authdemo-$$"
PASSWORD=$(openssl rand -hex 16)
ADMIN=$(openssl rand -hex 24)
ENV_FILE="$ROOT/apps/auth-demo/.env.local"
SERVICE_PID=""

cleanup() {
  [ -n "$SERVICE_PID" ] && kill "$SERVICE_PID" 2>/dev/null || true
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -f "$ENV_FILE"
}
trap cleanup EXIT INT TERM

for port in 4400 3100; do
  if lsof -ti "tcp:$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is in use. Stop whatever is running there and try again." >&2
    exit 1
  fi
done

docker run -d --name "$NAME" -e POSTGRES_PASSWORD="$PASSWORD" -p 127.0.0.1::5432 postgres:17-alpine >/dev/null
for _ in $(seq 1 60); do
  docker exec "$NAME" psql -U postgres -Atqc 'select 1' >/dev/null 2>&1 && break
  sleep 1
done
DB_PORT=$(docker port "$NAME" 5432/tcp | head -n 1 | sed 's/.*://')

cd "$ROOT"
cargo build -q -p multivrs-auth
DATABASE_URL="postgresql://postgres:$PASSWORD@127.0.0.1:$DB_PORT/postgres?sslmode=disable" \
AUTH_ENCRYPTION_KEY=$(openssl rand -base64 32) \
AUTH_CODE_SECRET=$(openssl rand -hex 24) \
AUTH_ADMIN_TOKEN="$ADMIN" \
AUTH_BASE_DOMAIN=auth.localhost \
AUTH_PUBLIC_SCHEME=http \
AUTH_PUBLIC_PORT=4400 \
AUTH_LISTEN=127.0.0.1:4400 \
RUST_LOG=warn,multivrs_auth::email=info \
  ./target/debug/multivrs-auth &
SERVICE_PID=$!
for _ in $(seq 1 60); do
  curl -sf http://127.0.0.1:4400/healthz >/dev/null && break
  sleep 0.5
done

# A fresh app for this run; its keys go to the demo's git-ignored env file.
curl -sf -X POST http://127.0.0.1:4400/admin/apps \
  -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  -d '{"name":"Northwind","slug":"northwind","owner_account":"local","settings":{"methods":{"password":true,"email_code":true,"google":false,"github":false},"allowed_redirect_urls":["http://localhost:3100/api/auth/callback"]}}' |
  ENV_FILE="$ENV_FILE" bun -e 'const app = await Bun.stdin.json();
    await Bun.write(process.env.ENV_FILE, `MULTIVRS_AUTH_ISSUER=${app.issuer}\nMULTIVRS_AUTH_CLIENT_ID=${app.client_id}\nMULTIVRS_AUTH_SECRET_KEY=${app.secret_key}\n`);'

echo
echo "  Demo:          http://localhost:3100"
echo "  Hosted pages:  http://northwind.auth.localhost:4400/sign-in"
echo "  Sign-in codes appear below as 'email (log transport)'."
echo

bun run --cwd apps/auth-demo dev
