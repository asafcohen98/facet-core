#!/bin/sh
# Writes the console's runtime settings from the container's environment, so one console image serves
# any company. Only addresses and the public (SPA) client id go here: never a secret.
#   CORDON_PROXY_URL          where the proxy answers, as the browser reaches it
#   CORDON_OIDC_ISSUER        the company's IdP (its /.well-known/openid-configuration is read)
#   CORDON_OIDC_CLIENT_ID     the public client registered for the console
#   CORDON_OIDC_SCOPE         optional, default "openid profile email"
#   CORDON_OIDC_TOKEN         optional: access_token (default) or id_token
set -eu
json() { printf '%s' "${1:-}" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n\r'; }
printf '{"proxyUrl":"%s","oidcIssuer":"%s","oidcClientId":"%s","oidcScope":"%s","oidcToken":"%s"}\n' \
  "$(json "${CORDON_PROXY_URL:-}")" "$(json "${CORDON_OIDC_ISSUER:-}")" "$(json "${CORDON_OIDC_CLIENT_ID:-}")" \
  "$(json "${CORDON_OIDC_SCOPE:-}")" "$(json "${CORDON_OIDC_TOKEN:-}")" > /tmp/cordon-config.json
echo "cordon: console settings written (proxy ${CORDON_PROXY_URL:-from the build})"
