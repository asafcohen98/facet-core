# syntax=docker/dockerfile:1.7
# Cordon's images, one Dockerfile with three targets:
#   docker build --target proxy   -t cordon-proxy .
#   docker build --target mcp     -t cordon-mcp .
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
ENV NODE_ENV=production MCP_HOST=0.0.0.0 MCP_PORT=4100
WORKDIR /app
COPY --from=mcp-build --chown=root:root /app /app
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4100/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["/app/packages/mcp-apps/node_modules/.bin/tsx", "/app/packages/mcp-apps/src/main.ts"]

# ---------- the console (static files) ----------
FROM base AS console-build
ARG VITE_FACET_PROXY_URL
ARG VITE_FACET_MCP_HOST_URL
ARG VITE_FACET_DESK_URL
ENV VITE_FACET_PROXY_URL=$VITE_FACET_PROXY_URL VITE_FACET_MCP_HOST_URL=$VITE_FACET_MCP_HOST_URL VITE_FACET_DESK_URL=$VITE_FACET_DESK_URL
RUN pnpm install --frozen-lockfile --filter "@facet-app/console..." && pnpm --filter @facet-app/console build

FROM nginxinc/nginx-unprivileged:1.27-alpine AS console
COPY --from=console-build /app/apps/console/dist /usr/share/nginx/html
EXPOSE 8080
