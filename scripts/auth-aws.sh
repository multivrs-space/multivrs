#!/usr/bin/env bash
# Host Multivrs Auth and the database API on AWS, one step at a time.
# Run from anywhere; each step says what to do next.
#
#   scripts/auth-aws.sh init      connect Terraform to its state
#   scripts/auth-aws.sh first     image stores and HTTPS certificates
#   scripts/auth-aws.sh images    build and upload both programs
#   scripts/auth-aws.sh apply     everything else
#   scripts/auth-aws.sh secrets   email login, shared keys, dashboard token
#   scripts/auth-aws.sh edge      let apps' own sign-in domains reach Auth
#   scripts/auth-aws.sh dns       the DNS records to add
#   scripts/auth-aws.sh move      give apps their address on multivrs.app
#   scripts/auth-aws.sh sender    send Auth's emails from multivrs.app
#   scripts/auth-aws.sh providers shared Google and GitHub through multivrs.app
#   scripts/auth-aws.sh databases give databases their address on multivrs.app
#   scripts/auth-aws.sh functions run databases' functions, about $25 a month
#   scripts/auth-aws.sh smtp      build and run the SMTP server, or update it
#   scripts/auth-aws.sh smtp-check   whether mail programs can reach it
#   scripts/auth-aws.sh smtp-machine give it a new machine, with the latest system
#
# Nothing secret is printed.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
ENV_DIR="$ROOT/infra/terraform/envs/auth"
VARS="$ENV_DIR/production.tfvars"
WEB_PROD="$ROOT/apps/web/.env.production"
REGION=us-east-1
DOMAIN=multivrs.space
APP_DOMAIN=auth.multivrs.app
MAIL_DOMAIN=multivrs.app
SMTP_DOMAIN=smtp.multivrs.app
DATA_DOMAIN=data.multivrs.app
DATA_CERT="module.data_api.aws_acm_certificate.more[\"$DATA_DOMAIN\"]"
APP_CERT="module.service.aws_acm_certificate.more[\"$APP_DOMAIN\"]"

# The AWS sign-in saved on this Mac (aws configure --profile multivrs-databases),
# unless another one is already set.
if [ -z "${AWS_ACCESS_KEY_ID:-}" ] && [ -z "${AWS_PROFILE:-}" ]; then
  export AWS_PROFILE=multivrs-databases
fi
export AWS_REGION=$REGION

tf() { terraform -chdir="$ENV_DIR" "$@"; }

# The bucket the database servers' Terraform already keeps its state in.
state_bucket() {
  python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['backend']['config']['bucket'])" \
    "$ROOT/infra/terraform/envs/us-east-1/.terraform/terraform.tfstate"
}

# A value from the dashboard's env files (production first), quotes removed,
# without printing it.
env_value() {
  local file found
  for file in "$WEB_PROD" "$ROOT/apps/web/.env.local" "$ROOT/apps/web/.env"; do
    found=$(sed -nE "s/^$1=[\"']?([^\"']*)[\"']?[[:space:]]*$/\1/p" "$file" 2>/dev/null | tail -n 1)
    [ -n "$found" ] && { echo "$found"; return 0; }
  done
  return 0
}

set_var() {
  local name=$1 value=$2
  if grep -qE "^#? *$name *=" "$VARS"; then
    sed -i '' -E "s|^#? *$name *=.*|$name = \"$value\"|" "$VARS"
  else
    echo "$name = \"$value\"" >>"$VARS"
  fi
}

# "_abc.auth.multivrs.space." -> "_abc.auth", for `vercel dns add`.
relative() {
  local name=${1%.}
  echo "${name%".$DOMAIN"}"
}

# ISSUED, PENDING_VALIDATION, FAILED... or nothing when it isn't made yet.
cert_status() {
  local arn
  arn=$(tf state show -no-color "$1" 2>/dev/null | sed -nE 's/^ *arn *= *"(.*)"/\1/p' | head -n 1)
  [ -z "$arn" ] && return 0
  aws acm describe-certificate --region "$REGION" --certificate-arn "$arn" \
    --query Certificate.Status --output text
}

case "${1:-}" in
init)
  tf init -input=false -backend-config="bucket=$(state_bucket)"
  echo
  echo "Next: scripts/auth-aws.sh first"
  ;;

first)
  tf apply -var-file="$VARS" \
    -target=module.service.aws_ecr_repository.this \
    -target=module.service.aws_acm_certificate.this \
    -target=module.data_api.aws_ecr_repository.this \
    -target=module.data_api.aws_acm_certificate.this
  echo
  echo "Next: add the certificate records (scripts/auth-aws.sh dns), then scripts/auth-aws.sh images"
  ;;

images)
  tag=$(date +%Y-%m-%d).$(date +%H%M)
  auth_repo=$(tf output -raw repository_url)
  api_repo=$(tf output -raw data_api_repository_url)
  aws ecr get-login-password --region "$REGION" |
    docker login --username AWS --password-stdin "${auth_repo%%/*}"
  cd "$ROOT"
  docker build --platform linux/amd64 -f apps/auth/Dockerfile -t "$auth_repo:$tag" .
  docker build --platform linux/amd64 -f apps/data-api/Dockerfile -t "$api_repo:$tag" .
  docker push "$auth_repo:$tag"
  docker push "$api_repo:$tag"
  set_var image_tag "$tag"
  set_var data_api_image_tag "$tag"
  echo
  echo "Uploaded $tag and saved it in production.tfvars."
  echo "Next: scripts/auth-aws.sh apply"
  ;;

apply)
  # A certificate AWS refused (say, before the CAA record let Amazon issue
  # for the domain) can't be retried, only made again.
  replace=()
  for cert in module.service.aws_acm_certificate.this module.data_api.aws_acm_certificate.this "$APP_CERT" "$DATA_CERT"; do
    status=$(cert_status "$cert")
    if [ "$status" = "FAILED" ]; then
      echo "Making the refused certificate again: $cert"
      replace+=("-replace=$cert")
    fi
  done
  tf apply -var-file="$VARS" ${replace[@]+"${replace[@]}"}
  echo
  echo "Next: scripts/auth-aws.sh dns (the address records), then scripts/auth-aws.sh secrets"
  ;;

secrets)
  # A login from SES > SMTP settings. Newer accounts get an authenticated
  # Mail Manager endpoint (username inp-..., its own server, port 587 with
  # STARTTLS); older ones an AKIA... login for SES's shared server.
  read -r -p "SES SMTP username (Enter keeps the saved one): " smtp_user
  case "$smtp_user" in
  "")
    transport=$(aws secretsmanager get-secret-value --region "$REGION" \
      --secret-id multivrs-auth/provided --query SecretString --output text |
      python3 -c 'import json,sys; print(json.load(sys.stdin).get("AUTH_EMAIL_TRANSPORT", "log"))')
    ;;
  inp-*)
    read -r -p "SMTP endpoint (from the same page): " smtp_host
    smtp_scheme=smtp smtp_port="587?tls=required"
    ;;
  AKIA*)
    smtp_host=email-smtp.$REGION.amazonaws.com
    smtp_scheme=smtps smtp_port=465
    ;;
  *)
    echo "That isn't a login from SES > SMTP settings (those start with inp- or AKIA)." >&2
    exit 1
    ;;
  esac
  if [ -n "$smtp_user" ]; then
  read -r -s -p "SES SMTP password: " smtp_pass
  echo
  transport=$(SMTP_USER="$smtp_user" SMTP_PASS="$smtp_pass" SMTP_HOST="$smtp_host" \
    SMTP_SCHEME="$smtp_scheme" SMTP_PORT="$smtp_port" python3 -c '
import os, urllib.parse as u
e = os.environ
q = lambda s: u.quote(s, safe="")
print(f"{e["SMTP_SCHEME"]}://{q(e["SMTP_USER"])}:{q(e["SMTP_PASS"])}@{e["SMTP_HOST"].strip()}:{e["SMTP_PORT"]}")')
  fi
  # The dashboard's own Google and GitHub apps, lent to development apps.
  provided=$(
    TRANSPORT="$transport" \
      GOOGLE_ID="$(env_value GOOGLE_CLIENT_ID)" \
      GOOGLE_SECRET="$(env_value GOOGLE_CLIENT_SECRET)" \
      GITHUB_ID="$(env_value GITHUB_CLIENT_ID)" \
      GITHUB_SECRET="$(env_value GITHUB_CLIENT_SECRET)" \
      python3 -c '
import json, os
e = os.environ
print(json.dumps({
  "AUTH_EMAIL_TRANSPORT": e["TRANSPORT"],
  "AUTH_DEV_GOOGLE_CLIENT_ID": e["GOOGLE_ID"],
  "AUTH_DEV_GOOGLE_CLIENT_SECRET": e["GOOGLE_SECRET"],
  "AUTH_DEV_GITHUB_CLIENT_ID": e["GITHUB_ID"],
  "AUTH_DEV_GITHUB_CLIENT_SECRET": e["GITHUB_SECRET"],
}))'
  )
  aws secretsmanager put-secret-value --region "$REGION" \
    --secret-id multivrs-auth/provided --secret-string "$provided" >/dev/null
  echo "Saved the email login and the shared Google and GitHub keys."

  serve_token=$(env_value MULTIVRS_SERVE_TOKEN)
  if [ -z "$serve_token" ]; then
    echo "MULTIVRS_SERVE_TOKEN is missing from apps/web/.env.production" >&2
    exit 1
  fi
  aws secretsmanager put-secret-value --region "$REGION" \
    --secret-id multivrs-data-api/dashboard --secret-string "$serve_token" >/dev/null
  echo "Saved the dashboard token for the database API."

  # The dashboard's key to Auth, into the dashboard's production settings.
  admin_token=$(aws secretsmanager get-secret-value --region "$REGION" \
    --secret-id multivrs-auth/service --query SecretString --output text |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["AUTH_ADMIN_TOKEN"])')
  TOKEN="$admin_token" python3 - "$WEB_PROD" <<'PY'
import os, re, sys
path, token = sys.argv[1], os.environ["TOKEN"]
text = open(path).read()
line = f'MULTIVRS_AUTH_ADMIN_TOKEN="{token}"'
if re.search(r"^MULTIVRS_AUTH_ADMIN_TOKEN=.*$", text, re.M):
    text = re.sub(r"^MULTIVRS_AUTH_ADMIN_TOKEN=.*$", line, text, flags=re.M)
else:
    text += ("" if text.endswith("\n") else "\n") + line + "\n"
open(path, "w").write(text)
PY
  echo "Saved MULTIVRS_AUTH_ADMIN_TOKEN in apps/web/.env.production."

  # Restart both, so they read the new values.
  for service in multivrs-auth multivrs-data-api; do
    aws ecs update-service --region "$REGION" --cluster multivrs-auth \
      --service "$service" --force-new-deployment >/dev/null
  done
  echo "Restarted Auth and the database API."
  echo
  echo "Last: copy the MULTIVRS_* lines from apps/web/.env.production to the dashboard's hosting."
  ;;

edge)
  # The same value Auth works out from its admin token (config.rs).
  aws secretsmanager get-secret-value --region "$REGION" \
    --secret-id multivrs-auth/service --query SecretString --output text |
    python3 -c 'import hashlib,hmac,json,sys
token = json.load(sys.stdin)["AUTH_ADMIN_TOKEN"].encode()
print(hmac.new(token, b"multivrs-auth-edge\x1f", hashlib.sha256).hexdigest(), end="")' |
    (cd "$ROOT/apps/serve-worker" && bunx wrangler secret put AUTH_PROXY_SECRET)
  ;;

dns)
  echo "Add these in Vercel > Domains > $DOMAIN > DNS Records (type CNAME for all):"
  echo
  printf '  %-45s  %s\n' "Name" "Value"
  for output in certificate_record data_api_certificate_record; do
    record=$(tf output -json "$output" 2>/dev/null || true)
    [ -z "$record" ] || [ "$record" = "null" ] && continue
    name=$(echo "$record" | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
    value=$(echo "$record" | python3 -c 'import json,sys; print(json.load(sys.stdin)["value"])')
    printf '  %-45s  %s\n' "$(relative "$name")" "${value%.}"
  done
  records=$(tf output -json dns_records 2>/dev/null || true)
  if [ -n "$records" ] && [ "$records" != "null" ]; then
    echo "$records" | python3 -c '
import json, sys
for name, target in json.load(sys.stdin).items():
    print(f"  {name.removesuffix(\".multivrs.space\"):<45}  {target}")'
  else
    echo
    echo "(auth, *.auth and data appear here after scripts/auth-aws.sh apply.)"
  fi
  app_records=$(tf output -json app_dns_records 2>/dev/null || true)
  if [ -n "$app_records" ] && [ "$app_records" != "null" ]; then
    echo
    echo "Add these in Cloudflare > multivrs.app > DNS, with the proxy off (grey cloud):"
    echo
    echo "$app_records" | python3 -c '
import json, sys
found = json.load(sys.stdin)
short = lambda name: name.rstrip(".").removesuffix(".multivrs.app")
rows = [("CAA", "@", "0 issue \"amazon.com\""), ("CAA", "@", "0 issuewild \"amazon.com\"")]
rows.append(("CNAME", short(found["certificate"]["name"]), found["certificate"]["value"].rstrip(".")))
rows += [("CNAME", short(name), to) for name, to in found["addresses"].items()]
for kind, name, value in rows:
    print(f"  {kind:<6} {name:<42}  {value}")'
    echo
    echo "Then: scripts/auth-aws.sh move"
  fi
  ;;

move)
  # Apps get https://<app>.auth.multivrs.app. Their old address keeps working.
  status=$(cert_status "$APP_CERT")
  if [ "$status" != "ISSUED" ]; then
    echo "The certificate for $APP_DOMAIN isn't ready (${status:-not made yet})."
    echo "Run scripts/auth-aws.sh apply, add the records from scripts/auth-aws.sh dns, and try again in a few minutes."
    exit 1
  fi
  balancer=$(tf output -json app_dns_records |
    python3 -c 'import json,sys; print(next(iter(json.load(sys.stdin)["addresses"].values())).lower())')
  for name in "$APP_DOMAIN" "check.$APP_DOMAIN"; do
    if [ "$(dig +short CNAME "$name" | tr 'A-Z' 'a-z' | sed 's/\.$//')" != "$balancer" ]; then
      echo "$name doesn't lead to Auth yet. Add its record with the proxy off, and try again in a few minutes."
      exit 1
    fi
  done
  set_var app_domain_ready true
  tf apply -var-file="$VARS"
  echo
  echo "New apps now live at https://<app>.$APP_DOMAIN, and the dashboard shows that address for every app."
  echo "Apps set up with the old one keep working as they are."
  ;;

sender)
  # Codes come from auth@multivrs.app for apps with no sender of their own.
  identity() {
    aws sesv2 get-email-identity --region "$REGION" --email-identity "$MAIL_DOMAIN" "$@" 2>/dev/null
  }
  if ! identity >/dev/null; then
    aws sesv2 create-email-identity --region "$REGION" --email-identity "$MAIL_DOMAIN" >/dev/null
    echo "Asked to send email from $MAIL_DOMAIN."
  fi
  if [ "$(identity --query VerifiedForSendingStatus --output text)" != "True" ]; then
    echo "Add these in Cloudflare > $MAIL_DOMAIN > DNS, with the proxy off (grey cloud):"
    echo
    for token in $(identity --query 'DkimAttributes.Tokens[]' --output text); do
      printf '  CNAME  %-45s  %s\n' "$token._domainkey" "$token.dkim.amazonses.com"
    done
    printf '  TXT    %-45s  %s\n' "_dmarc" "v=DMARC1; p=none;"
    echo
    echo "Then run scripts/auth-aws.sh sender again in a few minutes."
    exit 0
  fi
  # The email login Auth uses may send only as the addresses named here. The
  # old one stays, for what's sent until the new setting is live.
  aws iam put-user-policy --user-name multivrs-auth-mail --policy-name send-as-auth \
    --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"ses:SendRawEmail","Resource":"*","Condition":{"StringEquals":{"ses:FromAddress":["auth@'"$MAIL_DOMAIN"'","auth@'"$DOMAIN"'"]}}}]}'
  set_var email_from "Multivrs Auth <auth@$MAIL_DOMAIN>"
  tf apply -var-file="$VARS"
  echo
  echo "Sign in to an app by code to check that one arrives."
  ;;

providers)
  # Shared Google and GitHub sign-ins, for apps in development. Both refuse
  # an address they weren't told about, so they come first.
  status=$(cert_status "$APP_CERT")
  if [ "$status" != "ISSUED" ]; then
    echo "The certificate for $APP_DOMAIN isn't ready (${status:-not made yet})."
    exit 1
  fi
  echo "Add these beside the ones already there, in the Google and GitHub apps the dashboard signs in with:"
  echo
  echo "  Google  (Credentials > OAuth client > Authorized redirect URIs)"
  echo "    https://$APP_DOMAIN/shared/google/callback"
  echo "  GitHub  (Developer settings > OAuth Apps > callback URLs)"
  echo "    https://$APP_DOMAIN/shared/github/callback"
  echo
  read -r -p "Type yes once both are saved: " ready
  [ "$ready" = "yes" ] || exit 1
  set_var shared_domain "$APP_DOMAIN"
  tf apply -var-file="$VARS"
  ;;

databases)
  # The database API and the servers themselves. Their old addresses keep
  # working, so nothing already connected has to change.
  if [ -z "$(cert_status "$DATA_CERT")" ]; then
    tf apply -var-file="$VARS" -target="$DATA_CERT"
  fi
  # Each server's name, such as iad1-pg17.db, and where it leads.
  servers=$(terraform -chdir="$ROOT/infra/terraform/envs/us-east-1" output -json dns_records |
    python3 -c 'import json,sys
for name, to in json.load(sys.stdin).items(): print(name, to)')
  [ -n "$servers" ] || { echo "Couldn't read the database servers from Terraform." >&2; exit 1; }
  balancer=$(tf output -json dns_records | DOMAIN="auth.$DOMAIN" python3 -c 'import json,os,sys; print(json.load(sys.stdin)[os.environ["DOMAIN"]])')
  wanted=$(printf '%s %s\n%s\n' "${DATA_DOMAIN%".$MAIL_DOMAIN"}" "$balancer" "$servers")
  missing=
  while read -r name to; do
    found=$(dig +short CNAME "$name.$MAIL_DOMAIN" | tr 'A-Z' 'a-z' | sed 's/\.$//')
    [ "$found" = "$(echo "$to" | tr 'A-Z' 'a-z')" ] || missing=yes
  done <<<"$wanted"
  status=$(cert_status "$DATA_CERT")
  if [ -n "$missing" ] || [ "$status" != "ISSUED" ]; then
    arn=$(tf state show -no-color "$DATA_CERT" | sed -nE 's/^ *arn *= *"(.*)"/\1/p' | head -n 1)
    read -r proof proof_to < <(aws acm describe-certificate --region "$REGION" --certificate-arn "$arn" \
      --query 'Certificate.DomainValidationOptions[0].ResourceRecord.[Name,Value]' --output text)
    proof=${proof%.}
    echo
    echo "Add these in Cloudflare > $MAIL_DOMAIN > DNS, with the proxy off (grey cloud):"
    echo
    printf '  CNAME  %-42s  %s\n' "${proof%".$MAIL_DOMAIN"}" "${proof_to%.}"
    while read -r name to; do printf '  CNAME  %-42s  %s\n' "$name" "$to"; done <<<"$wanted"
    echo
    echo "Then run scripts/auth-aws.sh databases again in a few minutes (certificate: ${status:-not made yet})."
    exit 0
  fi
  set_var data_app_domain_ready true
  tf apply -var-file="$VARS"
  # What the dashboard shows and saves from now on.
  python3 - "$WEB_PROD" "https://$DATA_DOMAIN" <<'PY'
import re, sys
path, url = sys.argv[1:]
text = open(path).read()
line = f'MULTIVRS_DATA_API_URL="{url}"'
if re.search(r"^MULTIVRS_DATA_API_URL=.*$", text, re.M):
    text = re.sub(r"^MULTIVRS_DATA_API_URL=.*$", line, text, flags=re.M)
else:
    text += ("" if text.endswith("\n") else "\n") + line + "\n"
open(path, "w").write(text)
PY
  # The servers are listed in whichever env file the dashboard reads them from.
  servers_file=
  for file in "$WEB_PROD" "$ROOT/apps/web/.env.local" "$ROOT/apps/web/.env"; do
    grep -qE '^DATABASES_SERVERS=' "$file" 2>/dev/null || continue
    sed -i '' -E '/^DATABASES_SERVERS=/s/\.db\.multivrs\.space/.db.multivrs.app/g' "$file"
    servers_file=${servers_file:-$file}
  done
  echo
  echo "Last, copy these two to the dashboard's hosting, and deploy it again:"
  echo "  MULTIVRS_DATA_API_URL  from apps/web/.env.production"
  echo "  DATABASES_SERVERS      from ${servers_file#"$ROOT/"}"
  ;;

functions)
  # Where databases' functions run, and the database API that sends them there.
  repo=$(tf output -raw data_api_repository_url)
  tag=$(date +%Y-%m-%d).$(date +%H%M)
  aws ecr get-login-password --region "$REGION" |
    docker login --username AWS --password-stdin "${repo%%/*}"
  cd "$ROOT"
  docker build --platform linux/amd64 --target runner -f apps/data-api/Dockerfile -t "$repo:runner-$tag" .
  docker build --platform linux/amd64 --target api -f apps/data-api/Dockerfile -t "$repo:$tag" .
  docker push "$repo:runner-$tag"
  docker push "$repo:$tag"
  set_var functions_image_tag "runner-$tag"
  set_var data_api_image_tag "$tag"
  tf apply -var-file="$VARS"
  echo
  echo "In a few minutes, deploy a function with multivrs-db deploy to check it."
  ;;

smtp)
  repo=$(tf output -raw smtp_repository_url 2>/dev/null || true)
  if [[ "$repo" != *.amazonaws.com/* ]]; then
    echo "First, a place to keep its images."
    tf apply -var-file="$VARS" -target=module.smtp.aws_ecr_repository.this
    repo=$(tf output -raw smtp_repository_url)
  fi
  tag=$(date +%Y-%m-%d).$(date +%H%M)
  aws ecr get-login-password --region "$REGION" |
    docker login --username AWS --password-stdin "${repo%%/*}"
  cd "$ROOT"
  docker build --platform linux/arm64 -f apps/mail-smtp/Dockerfile -t "$repo:$tag" .
  docker push "$repo:$tag"
  set_var smtp_image_tag "$tag"
  tf apply -var-file="$VARS"
  echo
  if [ "$(dig +short A "$SMTP_DOMAIN")" != "$(tf output -raw smtp_address)" ]; then
    echo "Add this in Cloudflare > $MAIL_DOMAIN > DNS, with the proxy off (grey cloud):"
    echo
    printf '  A  %s  %s\n' "${SMTP_DOMAIN%".$MAIL_DOMAIN"}" "$(tf output -raw smtp_address)"
    echo
  fi
  echo "Then: scripts/auth-aws.sh smtp-check"
  ;;

smtp-check)
  address=$(tf output -raw smtp_address)
  found=$(dig +short A "$SMTP_DOMAIN" | tr '\n' ' ')
  if [ "${found% }" != "$address" ]; then
    echo "$SMTP_DOMAIN leads to ${found:-nowhere}, and should lead to $address."
    echo "Add the A record in Cloudflare with the proxy off (grey cloud)."
    exit 1
  fi
  python3 - "$SMTP_DOMAIN" <<'PY'
import smtplib, ssl, sys
host, bad = sys.argv[1], False
def try_port(port, connect):
    global bad
    try:
        server = connect()
        server.ehlo()
        ready = server.has_extn("auth")
        ends = server.sock.getpeercert()["notAfter"]
        server.quit()
        print(f"  {port}  {'ready' if ready else 'no logins offered'}, certificate until {ends}")
        bad |= not ready
    except (OSError, smtplib.SMTPException) as error:
        print(f"  {port}  not ready: {error}")
        bad = True
def starttls():
    server = smtplib.SMTP(host, 587, timeout=10)
    server.starttls(context=ssl.create_default_context())
    return server
try_port(587, starttls)
try_port(465, lambda: smtplib.SMTP_SSL(host, 465, timeout=10, context=ssl.create_default_context()))
if bad:
    print("The certificate can take a while after the DNS record is added: it tries again")
    print("after 1, 2, 4 minutes and so on. The log says why: CloudWatch > /multivrs/multivrs-smtp")
sys.exit(bad)
PY
  ;;

smtp-machine)
  # About five minutes without SMTP. The address stays, and the certificate
  # is asked for again.
  tf apply -var-file="$VARS" -replace='module.smtp.aws_instance.this[0]'
  echo
  echo "In a few minutes: scripts/auth-aws.sh smtp-check"
  ;;

*)
  sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
  ;;
esac
