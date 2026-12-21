#!/bin/bash
# Puts the Acme demo on a fresh Ubuntu server (Hetzner, DigitalOcean or any VPS with 4 GB of memory):
# Docker, the repository, new random passwords, HTTPS on three host names, and a few days of seeded use.
# Paste it as the server's "user data" (cloud-init) when you create it, or run it as root:
#   curl -fsSL https://raw.githubusercontent.com/asafcohen98/facet-core/claude/proxy-pivot/scripts/acme-host.sh | bash
# With no ACME_DOMAIN the host names come from the server's address through sslip.io
# (console.203-0-113-7.sslip.io and so on). With ACME_DOMAIN=acme.example.com, point
# console., api. and sso. at the server first.
# The passwords end up in /root/acme-credentials.txt and nowhere else.
set -euo pipefail
exec > >(tee -a /var/log/acme-host.log) 2>&1
BRANCH="${ACME_BRANCH:-claude/proxy-pivot}" DIR=/opt/cordon

command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
command -v git >/dev/null || { apt-get update -qq && apt-get install -y -qq git; }
[ -d "$DIR/.git" ] || git clone --depth 1 --branch "$BRANCH" https://github.com/asafcohen98/facet-core.git "$DIR"
git -C "$DIR" pull -q --ff-only || true
cd "$DIR/deploy/acme"

if [ -z "${ACME_DOMAIN:-}" ]; then
  IP="$(curl -fsS4 https://api.ipify.org)"
  ACME_DOMAIN="${IP//./-}.sslip.io"
fi
if [ ! -f .env ]; then
  rand() { openssl rand -base64 48 | tr -dc A-Za-z0-9 | head -c "$1"; }
  cat > .env <<ENV
POSTGRES_PASSWORD=$(rand 32)
KEYCLOAK_ADMIN_PASSWORD=$(rand 24)
ACME_DEMO_PASSWORD=acme-$(rand 10)
ACME_BILLING_KEY=$(rand 40)
ACME_CONSOLE_HOST=console.$ACME_DOMAIN
ACME_PROXY_HOST=api.$ACME_DOMAIN
ACME_KEYCLOAK_HOST=sso.$ACME_DOMAIN
ACME_CONSOLE_URL=https://console.$ACME_DOMAIN
ACME_PROXY_URL=https://api.$ACME_DOMAIN
ACME_KEYCLOAK_URL=https://sso.$ACME_DOMAIN
ENV
  chmod 600 .env
fi

COMPOSE=(docker compose -f compose.yaml -f compose.hosted.yaml)
"${COMPOSE[@]}" up -d --build --wait --wait-timeout 900
"${COMPOSE[@]}" run --rm check || true
"${COMPOSE[@]}" run --rm traffic || true

set -a; . ./.env; set +a
cat > /root/acme-credentials.txt <<TXT
Acme demo on Cordon
Console:  $ACME_CONSOLE_URL
People:   ada@acme.example (admin), fiona@acme.example (finance), sam@acme.example (support), vera@acme.example (viewer)
Password: $ACME_DEMO_PASSWORD
Keycloak admin: ssh -L 8180:localhost:8180 root@<this server>, then http://localhost:8180/admin as admin / $KEYCLOAK_ADMIN_PASSWORD
TXT
chmod 600 /root/acme-credentials.txt
echo "Acme is up at $ACME_CONSOLE_URL. Sign-in details: /root/acme-credentials.txt"
