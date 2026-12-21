#!/bin/bash
# Starts the Cordon demo behind public URLs (a hosted preview, e.g. a Vercel Sandbox with ports
# 5173, 4000, 4100, 5177, 5178 and 5179 exposed). Pass each port's public origin:
#   CONSOLE_URL=… PROXY_URL=… MCP_URL=… HOST_URL=… SANDBOX_URL=… DESK_URL=… scripts/preview-start.sh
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
echo "console: $CONSOLE_URL"
wait
