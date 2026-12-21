#!/bin/bash
# Starts the Cordon demo behind public URLs (a hosted preview, e.g. a Vercel Sandbox with ports
# 5173, 4000, 4100, 5177, 5178 and 5179 exposed). Pass each port's public origin:
#   CONSOLE_URL=… PROXY_URL=… MCP_URL=… HOST_URL=… SANDBOX_URL=… DESK_URL=… scripts/preview-start.sh
# Optional, for the admin console with sign-in (ports 5190, 4300, 5181): IDP_URL, SSO_PROXY_URL, ADMIN_URL.
# Optional on top, for MCP clients such as Claude signing in per employee (ports 4400, 4500): BROKER_URL, OAUTH_MCP_URL.
# Needs `pnpm install` and `pnpm --filter @facet/mcp-apps build:app` first. Logs go to /tmp/cordon-logs.
set -euo pipefail
: "${CONSOLE_URL:?}" "${PROXY_URL:?}" "${MCP_URL:?}" "${HOST_URL:?}" "${SANDBOX_URL:?}" "${DESK_URL:?}"
cd "$(dirname "$0")/.."
LOGS=/tmp/cordon-logs
mkdir -p "$LOGS"
nohup pnpm --filter @facet-app/billing-api start >"$LOGS/billing.log" 2>&1 &
FACET_HOST=0.0.0.0 FACET_ALLOWED_ORIGINS="$CONSOLE_URL,$HOST_URL,$DESK_URL" nohup pnpm --filter @facet/proxy start >"$LOGS/proxy.log" 2>&1 &
MCP_HOST=0.0.0.0 FACET_MCP_ALLOWED_ORIGINS="$HOST_URL" FACET_PROXY_URL=http://127.0.0.1:4000 nohup pnpm --filter @facet/mcp-apps start >"$LOGS/mcp.log" 2>&1 &
FACET_MCP_HOST_LISTEN=0.0.0.0 FACET_MCP_HOST_ORIGIN="$HOST_URL" FACET_MCP_SANDBOX_ORIGIN="$SANDBOX_URL" FACET_MCP_URL="$MCP_URL/mcp" \
  FACET_PROXY_URL="$PROXY_URL" FACET_CONSOLE_ORIGINS="$CONSOLE_URL" FACET_ALLOWED_HOSTS=.vercel.run \
  nohup pnpm --filter @facet-app/mcp-host dev >"$LOGS/host.log" 2>&1 &
(cd apps/console && VITE_FACET_PROXY_URL="$PROXY_URL" VITE_FACET_MCP_HOST_URL="$HOST_URL" VITE_FACET_DESK_URL="$DESK_URL" pnpm exec vite build >"$LOGS/console-build.log" 2>&1)
(cd apps/console && FACET_ALLOWED_HOSTS=.vercel.run nohup pnpm exec vite preview --host 0.0.0.0 --port 5173 --strictPort >"$LOGS/console.log" 2>&1 &)
(cd apps/support-desk && VITE_FACET_PROXY_URL="$PROXY_URL" pnpm exec vite build >"$LOGS/desk-build.log" 2>&1)
(cd apps/support-desk && FACET_ALLOWED_HOSTS=.vercel.run nohup pnpm exec vite preview --host 0.0.0.0 --port 5179 --strictPort >"$LOGS/desk.log" 2>&1 &)
if [ -n "${IDP_URL:-}" ] && [ -n "${SSO_PROXY_URL:-}" ] && [ -n "${ADMIN_URL:-}" ]; then
  # A test IdP ("Acme"), a proxy that takes its tokens, and the console built as the admin console.
  # With BROKER_URL and OAUTH_MCP_URL too: Cordon's OAuth broker (a confidential client at the test IdP)
  # and an MCP server that takes its tokens. Add $OAUTH_MCP_URL/mcp as a custom connector in Claude.
  BROKER_SECRET="$(head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9)"
  EXCHANGE_SECRET="$(head -c 48 /dev/urandom | base64 | tr -dc A-Za-z0-9)"
  IDP_BROKER=()
  PROXY_BROKER=()
  if [ -n "${BROKER_URL:-}" ] && [ -n "${OAUTH_MCP_URL:-}" ]; then
    IDP_BROKER=(TEST_IDP_BROKER_REDIRECT="$BROKER_URL/callback" TEST_IDP_BROKER_SECRET="$BROKER_SECRET")
    PROXY_BROKER=(CORDON_BROKER_ISSUER="$BROKER_URL" CORDON_BROKER_JWKS_URL=http://127.0.0.1:4400/jwks)
  fi
  env TEST_IDP_LISTEN=0.0.0.0 TEST_IDP_ISSUER="$IDP_URL" TEST_IDP_REDIRECTS="$ADMIN_URL/" "${IDP_BROKER[@]}" \
    nohup pnpm --filter @facet-app/test-idp start >"$LOGS/idp.log" 2>&1 &
  env FACET_HOST=0.0.0.0 FACET_PORT=4300 FACET_ALLOWED_ORIGINS="$ADMIN_URL" FACET_TENANTS=northwind,globex FACET_SIGNING_KEY=.facet/sso-signing \
    CORDON_IDENTITY_PROVIDER=oidc CORDON_OIDC_ISSUER="$IDP_URL" CORDON_OIDC_JWKS_URL=http://127.0.0.1:5190/jwks CORDON_OIDC_AUDIENCE=cordon "${PROXY_BROKER[@]}" \
    nohup pnpm --filter @facet/proxy start >"$LOGS/sso-proxy.log" 2>&1 &
  (cd apps/console && VITE_FACET_PROXY_URL="$SSO_PROXY_URL" VITE_CORDON_OIDC_ISSUER="$IDP_URL" VITE_CORDON_OIDC_CLIENT_ID=cordon-console pnpm exec vite build --outDir dist-sso >"$LOGS/admin-build.log" 2>&1)
  # A second `vite preview` in the same project is refused (Vite's command lock), so serve the static build directly.
  (cd apps/console/dist-sso && nohup python3 -m http.server 5181 --bind 0.0.0.0 >"$LOGS/admin.log" 2>&1 &)
  echo "admin console: $ADMIN_URL"
  if [ "${#PROXY_BROKER[@]}" -gt 0 ]; then
    env CORDON_BROKER_HOST=0.0.0.0 CORDON_BROKER_ISSUER="$BROKER_URL" CORDON_BROKER_RESOURCES="$OAUTH_MCP_URL/mcp" \
      CORDON_BROKER_UPSTREAM_ISSUER="$IDP_URL" CORDON_BROKER_UPSTREAM_CLIENT_ID=cordon-broker CORDON_BROKER_UPSTREAM_CLIENT_SECRET="$BROKER_SECRET" \
      CORDON_BROKER_EXCHANGE_CLIENT_ID=cordon-mcp CORDON_BROKER_EXCHANGE_SECRET="$EXCHANGE_SECRET" CORDON_BROKER_EXCHANGE_AUDIENCE=cordon \
      nohup pnpm --filter @facet/oauth-broker start >"$LOGS/broker.log" 2>&1 &
    env MCP_HOST=0.0.0.0 MCP_PORT=4500 FACET_PROXY_URL=http://127.0.0.1:4300 FACET_MCP_ALLOWED_ORIGINS="$ADMIN_URL" \
      CORDON_MCP_RESOURCE="$OAUTH_MCP_URL/mcp" CORDON_MCP_AUTH_ISSUER="$BROKER_URL" CORDON_MCP_AUTH_INTERNAL_URL=http://127.0.0.1:4400 \
      CORDON_MCP_CLIENT_ID=cordon-mcp CORDON_MCP_CLIENT_SECRET="$EXCHANGE_SECRET" CORDON_MCP_PROXY_AUDIENCE=cordon \
      nohup pnpm --filter @facet/mcp-apps start >"$LOGS/oauth-mcp.log" 2>&1 &
    echo "MCP connector URL: $OAUTH_MCP_URL/mcp"
  fi
fi
echo "console: $CONSOLE_URL"
wait
