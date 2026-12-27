# syntax=docker/dockerfile:1.7
# Cordon's images, one Dockerfile with four targets:
#   docker build --target proxy   -t cordon-proxy .
#   docker build --target mcp     -t cordon-mcp .
#   docker build --target broker  -t cordon-broker .
#   docker build --target console -t cordon-console --build-arg VITE_FACET_PROXY_URL=https://cordon.example .
# Every image runs as a non-root user and needs nothing written outside /tmp and /app/.facet.

FROM node:22-bookworm-slim AS base
# Dev dependencies are needed: the services run TypeScript through tsx, and the front ends build with Vite.
ENV CI=1 PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
WORKDIR /app
COPY . .

# ---------- the proxy: Render Gate, Action Gate, audit, admin API ----------
FROM base AS proxy-build
RUN pnpm install --frozen-lockfile --filter "@facet/proxy..."

FROM node:22-bookworm-slim AS proxy
# The runtime needs node only: npm and corepack (and their dependencies' CVEs) are removed.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production FACET_HOST=0.0.0.0 FACET_PORT=4000
WORKDIR /app
COPY --from=proxy-build --chown=root:root /app /app
RUN mkdir -p /app/.facet && chown node:node /app/.facet
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["/app/packages/proxy/node_modules/.bin/tsx", "/app/packages/proxy/src/main.ts"]

# ---------- the MCP Apps server: what Claude, Copilot or an internal bot connects to ----------
FROM base AS mcp-build
RUN pnpm install --frozen-lockfile --filter "@facet/mcp-apps..." && pnpm --filter @facet/mcp-apps build:app

FROM node:22-bookworm-slim AS mcp
# The runtime needs node only: npm and corepack (and their dependencies' CVEs) are removed.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production MCP_HOST=0.0.0.0 MCP_PORT=4100
WORKDIR /app
COPY --from=mcp-build --chown=root:root /app /app
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4100/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["/app/packages/mcp-apps/node_modules/.bin/tsx", "/app/packages/mcp-apps/src/main.ts"]

# ---------- the OAuth broker: per-employee sign-in for MCP clients ----------
FROM base AS broker-build
RUN pnpm install --frozen-lockfile --filter "@facet/oauth-broker..."

FROM node:22-bookworm-slim AS broker
# The runtime needs node only: npm and corepack (and their dependencies' CVEs) are removed.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production CORDON_BROKER_HOST=0.0.0.0 CORDON_BROKER_PORT=4400
WORKDIR /app
COPY --from=broker-build --chown=root:root /app /app
USER node
EXPOSE 4400
HEALTHCHECK --interval=15s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4400/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["/app/packages/oauth-broker/node_modules/.bin/tsx", "/app/packages/oauth-broker/src/main.ts"]

# ---------- a stand-in company backend (the reference installs' billing API) ----------
FROM base AS billing-build
RUN pnpm install --frozen-lockfile --filter "@facet-app/billing-api..."

FROM node:22-bookworm-slim AS billing
# The runtime needs node only: npm and corepack (and their dependencies' CVEs) are removed.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production BILLING_HOST=0.0.0.0 BILLING_PORT=4200
WORKDIR /app
COPY --from=billing-build --chown=root:root /app /app
USER node
EXPOSE 4200
HEALTHCHECK --interval=15s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4200/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["/app/apps/billing-api/node_modules/.bin/tsx", "/app/apps/billing-api/src/main.ts"]

# ---------- the console (static files) ----------
FROM base AS console-build
ARG VITE_FACET_PROXY_URL
ARG VITE_FACET_MCP_HOST_URL
ARG VITE_FACET_DESK_URL
# With an IdP set, the console is the admin console only (sign-in with OIDC + PKCE); without one, the demo harness.
ARG VITE_CORDON_OIDC_ISSUER
ARG VITE_CORDON_OIDC_CLIENT_ID
ARG VITE_CORDON_OIDC_SCOPE
ARG VITE_CORDON_OIDC_TOKEN
ENV VITE_FACET_PROXY_URL=$VITE_FACET_PROXY_URL VITE_FACET_MCP_HOST_URL=$VITE_FACET_MCP_HOST_URL VITE_FACET_DESK_URL=$VITE_FACET_DESK_URL \
    VITE_CORDON_OIDC_ISSUER=$VITE_CORDON_OIDC_ISSUER VITE_CORDON_OIDC_CLIENT_ID=$VITE_CORDON_OIDC_CLIENT_ID VITE_CORDON_OIDC_SCOPE=$VITE_CORDON_OIDC_SCOPE VITE_CORDON_OIDC_TOKEN=$VITE_CORDON_OIDC_TOKEN
RUN pnpm install --frozen-lockfile --filter "@facet-app/console..." && pnpm --filter @facet-app/console build

FROM nginxinc/nginx-unprivileged:1.30-alpine AS console
# The base's own packages patched to today's fixes, then back to its unprivileged user.
USER root
RUN apk upgrade --no-cache
USER 101
COPY --from=console-build /app/apps/console/dist /usr/share/nginx/html
# Settings at start-up from the environment (CORDON_PROXY_URL, CORDON_OIDC_*), so one image serves any company.
COPY deploy/console/default.conf /etc/nginx/conf.d/default.conf
COPY --chmod=755 deploy/console/40-cordon-config.sh /docker-entrypoint.d/40-cordon-config.sh
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
