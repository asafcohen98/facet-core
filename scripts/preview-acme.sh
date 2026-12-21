#!/bin/bash
# The Acme reference install (deploy/acme) without Docker, for a hosted preview such as a Vercel Sandbox:
# Keycloak, OPA and Postgres run as plain processes next to Cordon and Acme's billing API.
#   CONSOLE_URL=https://… PROXY_URL=https://… KEYCLOAK_URL=https://… scripts/preview-acme.sh
# Ports: console 5181, proxy 4300, Keycloak 8180. Needs `pnpm install` first, Java 21, and network access
# to download Keycloak and OPA. Prints the people's password; logs go to /tmp/acme-logs.
set -euo pipefail
: "${CONSOLE_URL:?}" "${PROXY_URL:?}" "${KEYCLOAK_URL:?}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS=/tmp/acme-logs TOOLS=/tmp/acme-tools
mkdir -p "$LOGS" "$TOOLS"
rand() { head -c 32 /dev/urandom | base64 | tr -dc A-Za-z0-9 | head -c "$1"; }
export ACME_DEMO_PASSWORD="${ACME_DEMO_PASSWORD:-acme-$(rand 10)}" ACME_CONSOLE_URL="$CONSOLE_URL"
BILLING_KEY="$(rand 32)"

# Keycloak, with Acme's realm (people, roles, the console's PKCE client).
KC=keycloak-26.0.7
[ -d "$TOOLS/$KC" ] || curl -fsSL "https://github.com/keycloak/keycloak/releases/download/26.0.7/$KC.tar.gz" | tar -xz -C "$TOOLS"
mkdir -p "$TOOLS/$KC/data/import" && cp "$ROOT/deploy/acme/keycloak/acme-realm.json" "$TOOLS/$KC/data/import/"
KC_BOOTSTRAP_ADMIN_USERNAME=admin KC_BOOTSTRAP_ADMIN_PASSWORD="$(rand 20)" KC_HOSTNAME="$KEYCLOAK_URL" KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true \
  KC_PROXY_HEADERS=xforwarded KC_HTTP_ENABLED=true KC_HEALTH_ENABLED=true \
  nohup "$TOOLS/$KC/bin/kc.sh" start-dev --import-realm --http-port=8180 >"$LOGS/keycloak.log" 2>&1 &

# OPA with Acme's policy.
[ -x "$TOOLS/opa" ] || { curl -fsSL -o "$TOOLS/opa" https://github.com/open-policy-agent/opa/releases/download/v1.0.0/opa_linux_amd64_static && chmod +x "$TOOLS/opa"; }
nohup "$TOOLS/opa" run --server --addr 127.0.0.1:8181 "$ROOT/deploy/acme/opa" >"$LOGS/opa.log" 2>&1 &

# Postgres for the activity log, when the machine has it; otherwise the log stays in memory.
STORE=(FACET_STORE=memory)
if command -v pg_ctlcluster >/dev/null || ls /usr/lib/postgresql/*/bin/initdb >/dev/null 2>&1; then
  PGBIN="$(dirname "$(ls /usr/lib/postgresql/*/bin/initdb | tail -1)")" PGDATA=/tmp/acme-pg PGPASS="$(rand 20)"
  if [ ! -d "$PGDATA" ]; then echo "$PGPASS" >/tmp/acme-pgpass && "$PGBIN/initdb" -D "$PGDATA" -U cordon --pwfile=/tmp/acme-pgpass -A scram-sha-256 >"$LOGS/pg-init.log"; else PGPASS="$(cat /tmp/acme-pgpass)"; fi
  "$PGBIN/pg_ctl" -D "$PGDATA" -o "-k /tmp -p 55432 -c listen_addresses=127.0.0.1" -l "$LOGS/postgres.log" start >/dev/null
  sleep 2; PGPASSWORD="$PGPASS" "$PGBIN/createdb" -h 127.0.0.1 -p 55432 -U cordon cordon 2>/dev/null || true
  STORE=(FACET_STORE=postgres "DATABASE_URL=postgres://cordon:$PGPASS@127.0.0.1:55432/cordon")
fi

# Acme's billing API.
BILLING_SERVICE_KEY="$BILLING_KEY" BILLING_PORT=4200 nohup pnpm --dir "$ROOT" --filter @facet-app/billing-api start >"$LOGS/billing.log" 2>&1 &

for _ in $(seq 1 90); do curl -fsS http://127.0.0.1:8180/realms/acme/.well-known/openid-configuration >/dev/null 2>&1 && break; sleep 2; done

# Cordon, in company mode, exactly as deploy/acme/compose.yaml sets it.
PROXY_ENV=(FACET_DEMO=0 FACET_HOST=0.0.0.0 FACET_PORT=4300 "${STORE[@]}" FACET_SIGNING_KEY=.facet/acme-signing
  FACET_MANIFEST="$ROOT/config/manifest.billing.yaml" FACET_OPENAPI="$ROOT/apps/billing-api/openapi.yaml" CORDON_BACKEND_OPENAPI="$ROOT/apps/billing-api/openapi.yaml"
  FACET_TENANTS=acme FACET_ALLOWED_ORIGINS="$CONSOLE_URL"
  CORDON_IDENTITY_PROVIDER=oidc CORDON_OIDC_ISSUER="$KEYCLOAK_URL/realms/acme" CORDON_OIDC_JWKS_URL=http://127.0.0.1:8180/realms/acme/protocol/openid-connect/certs
  CORDON_OIDC_AUDIENCE=cordon CORDON_OIDC_FIXED_TENANT=acme CORDON_OIDC_USER_CLAIM=email
  CORDON_POLICY_PROVIDER=opa CORDON_OPA_URL=http://127.0.0.1:8181
  CORDON_FLAG_PROVIDER=openfeature CORDON_FLAGD_FILE="$ROOT/deploy/acme/config/flags.json"
  CORDON_BACKEND_URL=http://127.0.0.1:4200 CORDON_BACKEND_AUTH=service-key CORDON_BACKEND_SERVICE_KEY="$BILLING_KEY")
(cd "$ROOT/packages/proxy" && env "${PROXY_ENV[@]}" pnpm exec tsx src/preflight-main.ts | tee "$LOGS/check.log") || true
(cd "$ROOT/packages/proxy" && env "${PROXY_ENV[@]}" nohup pnpm exec tsx src/main.ts >"$LOGS/proxy.log" 2>&1 &)

# The console: one build, its settings served beside it as the console image does.
(cd "$ROOT/apps/console" && pnpm exec vite build --outDir dist-acme >"$LOGS/console-build.log" 2>&1)
printf '{"proxyUrl":"%s","oidcIssuer":"%s/realms/acme","oidcClientId":"cordon-console"}\n' "$PROXY_URL" "$KEYCLOAK_URL" >"$ROOT/apps/console/dist-acme/cordon-config.json"
(cd "$ROOT/apps/console/dist-acme" && nohup python3 -m http.server 5181 --bind 0.0.0.0 >"$LOGS/console.log" 2>&1 &)

for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:4300/healthz >/dev/null 2>&1 && break; sleep 1; done
SEED_PROFILE=acme TOKEN_URL=http://127.0.0.1:8180/realms/acme/protocol/openid-connect/token TOKEN_CLIENT_ID=acme-agent \
  TOKEN_PASSWORD="$ACME_DEMO_PASSWORD" PROXY=http://127.0.0.1:4300 node "$ROOT/scripts/pilot-seed.mjs" | tee "$LOGS/seed.log" || true
echo "console: $CONSOLE_URL"
echo "people: ada, fiona, sam, vera @acme.example; password $ACME_DEMO_PASSWORD"
