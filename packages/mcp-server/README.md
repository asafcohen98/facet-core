# @facet/mcp-server

Exposes each approved element as an MCP App: a tool plus a `ui://` resource rendered by the host in a
sandboxed iframe. Setup, tools, security model and Claude Desktop config: [`docs/mcp.md`](../../docs/mcp.md).

- `src/catalog.ts`: manifests → tools (descriptions, filters, surface exclusions). Pure.
- `src/mcp.ts`: the MCP server (element tools, resources, app-only `facet_gateway` tool).
- `src/gateway.ts`: server-side `mcp` sessions and the allowlist of gateway calls the app may make.
- `src/server.ts` / `src/main.ts`: Streamable HTTP on `/mcp`; `src/stdio.ts`: stdio for desktop hosts.
- `app/`: the element app bundled into one HTML file (`pnpm build:app` → `dist/app.html`).

Dev port: 4100 (`MCP_SERVER_PORT`). Health: `GET /healthz`, readiness: `GET /readyz`.
