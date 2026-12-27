#!/bin/sh
# Writes the console's runtime settings from the container's environment, so one console image serves
# any company. Only addresses and the public (SPA) client id go here: never a secret.
#   CORDON_PROXY_URL          where the proxy answers, as the browser reaches it
#   CORDON_OIDC_ISSUER        the company's IdP (its /.well-known/openid-configuration is read)
#   CORDON_OIDC_CLIENT_ID     the public client registered for the console
#   CORDON_OIDC_SCOPE         optional, default "openid profile email"
#   CORDON_OIDC_TOKEN         optional: access_token (default) or id_token
#   CORDON_CONSOLE_CONNECT    optional: more origins the page may call, space-separated, for an IdP whose
#                             token or key endpoints are on another host than its issuer
# It also writes the page's Content-Security-Policy: the console's code from its own address only, and calls
# to Cordon and the sign-in provider only, so the browser itself refuses anything else.
set -eu
json() { printf '%s' "${1:-}" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n\r'; }
printf '{"proxyUrl":"%s","oidcIssuer":"%s","oidcClientId":"%s","oidcScope":"%s","oidcToken":"%s"}\n' \
  "$(json "${CORDON_PROXY_URL:-}")" "$(json "${CORDON_OIDC_ISSUER:-}")" "$(json "${CORDON_OIDC_CLIENT_ID:-}")" \
  "$(json "${CORDON_OIDC_SCOPE:-}")" "$(json "${CORDON_OIDC_TOKEN:-}")" > /tmp/cordon-config.json

# scheme://host[:port] of an http(s) address; nothing for anything else, so no setting can add other text.
origin() { printf '%s' "${1:-}" | sed -n -E 's#^(https?://[A-Za-z0-9.-]+(:[0-9]+)?)([/?#].*)?$#\1#p'; }
connect=""
for u in "${CORDON_PROXY_URL:-}" "${CORDON_OIDC_ISSUER:-}" ${CORDON_CONSOLE_CONNECT:-}; do
  o="$(origin "$u")"
  [ -n "$o" ] && case " $connect " in *" $o "*) ;; *) connect="$connect $o" ;; esac
done
csp="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'$connect; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
printf 'add_header Content-Security-Policy "%s" always;\n' "$csp" > /tmp/cordon-csp.conf
echo "cordon: console settings written (proxy ${CORDON_PROXY_URL:-from the build}; page may call:${connect:- its own address only})"
