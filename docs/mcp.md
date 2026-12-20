# Facet MCP server: elements inside AI assistants

`packages/mcp-server` exposes each approved element as an **MCP App**: a tool the assistant can call,
plus a `ui://` resource that the host renders in a sandboxed iframe in the chat. The element inside the
iframe is the same element core as in the customer apps (M5): it renders the vendor's own component
(Halvard UI on Carbon) with the published mapping, under the gateway's policies.

Built on the official SDKs: `@modelcontextprotocol/server` / `client` 2.x and the MCP Apps extension
`@modelcontextprotocol/ext-apps` 2.x (`registerAppTool`, `registerAppResource`, `App`, `AppBridge`).

## What the assistant gets

One tool per element whose approved manifest allows the `mcp` surface:

| Tool | Element | UI resource |
|---|---|---|
| `halvard_alerts` | Alerts (filters `severity`, `status`, `hostname`) | `ui://facet/halvard.alerts` |
| `halvard_hosts` | Hosts (filters `status`, `min_risk`; Contain / Release) | `ui://facet/halvard.hosts` |
| `halvard_vulnerabilities` | Vulnerabilities (filters `severity`, `host`) | `ui://facet/halvard.vulnerabilities` |
| `facet_approvals` | The approvals queue (approve or reject pending actions) | `ui://facet/facet.approvals` |

`halvard.users` is **not offered**: its manifest restricts it from AI assistants ("Personal data about
employees is not shown inside AI assistants."). The gateway also enforces this: a session minted for the
`mcp` surface cannot render it.

Filters come from the list operation's declared query parameters (pagination excluded), so
"show critical alerts" becomes `halvard_alerts({ severity: "critical" })`.

**Descriptions** are generated from the approved manifest: purpose, when to use it, business context and,
for each action, its label, side effects, how to reverse it, blast radius and whether it needs approval.
Example (hosts): `Contain: Isolate host … Reversible with "Release host". … needs approval by soc-lead
before it runs.` No API data ever appears in a tool description.

**The tool result for the model** carries only the decision and the accepted filters, for example
`Showing the Alerts element to the person (filters: severity = critical). The records are shown in the
element only and are not part of this result.` Records go to the UI (`structuredContent` / the element's
own reads), never into the model's context (principle 5: API data is data, and is never fed into a prompt
that can trigger actions).

**Actions** (Contain, Release, Approve, Reject) run only from buttons inside the element, after the
confirmation dialog, through the gateway's policy. The model has no tool that performs an action.

## How a call flows

```
assistant ──tools/call halvard_alerts──▶ mcp-server ──POST /v1/sessions (vendor key, surface mcp)──▶ gateway
                                             │        ◀── session (5-15 min, cached per person) ──
host ◀── result + ui://facet/halvard.alerts ─┘
host renders the resource in a sandboxed iframe (CSP connect-src 'none')
element core ──tools/call facet_gateway {GET /v1/upstreams/halvard/alerts?severity=critical}──▶ mcp-server ──▶ gateway
```

- The person's element session is held by the MCP server. The iframe holds a placeholder session
  (`https://gateway.facet.invalid`) and cannot reach any network: every read and action is a call to the
  **app-only** tool `facet_gateway` (visibility `["app"]`, hidden from the model), which forwards an
  allowlisted request to the gateway: element decision and mapping, upstream reads, `POST /v1/actions`,
  the approvals list and approve/reject. Anything else is refused with `403 not_allowed`.
- Writes therefore go through the same policy engine, approvals and hash-chained audit log as every other
  surface. Audit entries for actions carry `details.surface: "mcp"`.
- The UI bundle is one self-contained HTML file (`dist/app.html`, built by `pnpm --filter
  @facet/mcp-server build:app`), with `_meta.ui.csp` `connectDomains: []` and `resourceDomains: []`.

## Endpoints

| Transport | Entry | Who the person is |
|---|---|---|
| Streamable HTTP | `POST http://127.0.0.1:4100/mcp` (stateless; `GET`/`DELETE` answer 405) | `Authorization: Bearer <token>` |
| stdio | `pnpm --filter @facet/mcp-server stdio` | `FACET_MCP_TOKEN` |

Requests with an `Origin` header that is not in `FACET_MCP_ALLOWED_ORIGINS` get 403; requests without a
known bearer get 401 with `WWW-Authenticate: Bearer realm="facet-mcp"`.

### People (POC)

Development tokens, local only, for the fictional Acme Bank tenant:

| Token | Person | Role |
|---|---|---|
| `fct_mcp_dev_analyst_local_only` | ana.analyst | analyst |
| `fct_mcp_dev_soc_lead_local_only` | sam.soc-lead | soc-lead |

`FACET_MCP_USERS` (JSON object `{"<token, 24+ chars>": {"tenantId", "userId", "role"}}`) adds people;
`FACET_MCP_DEV_USERS=off` removes the development tokens. Tokens are compared as SHA-256 digests in
constant time. OAuth 2.1 (the MCP authorization spec) replaces this before production; see open questions.

### Environment

| Variable | Default | Meaning |
|---|---|---|
| `FACET_GATEWAY_URL` | `http://127.0.0.1:4000` | Gateway the server mints sessions from |
| `FACET_VENDOR_KEY` | `fct_sk_demo_halvard_local_only` | Vendor key used to mint `mcp` sessions (server side only) |
| `FACET_MCP_UPSTREAMS` | `halvard` | Upstreams whose approved elements become tools |
| `FACET_MCP_ALLOWED_ORIGINS` | `http://127.0.0.1:5177` | Browser origins allowed to call `/mcp` |
| `FACET_CONFIG_ROOT` | repo root | Where `manifests/` and `mappings/` are read from |
| `FACET_MCP_TOKEN` | none | stdio only: which person this process serves |
| `MCP_SERVER_PORT` | `4100` | HTTP port |

## Try it locally: the reference host

`pnpm dev` starts everything, including a small reference MCP Apps host:

- http://127.0.0.1:5177 (`?as=soc-lead` for Sam). Pick a tool, give arguments, send. The host renders
  the app through a sandbox proxy on a second origin (http://127.0.0.1:5178), the architecture the MCP
  Apps spec describes for web hosts: the outer iframe is `allow-scripts allow-same-origin` on its own
  origin; the inner iframe is `sandbox="allow-scripts"` (opaque origin) with the resource's CSP injected;
  messages are relayed only between the expected windows and origins.
- The host connects with `@modelcontextprotocol/client` over Streamable HTTP and drives the app with
  `AppBridge`. It has no model: you choose the tool call the assistant would make. It is a test harness
  for the protocol, not a product.

`e2e/m6-mcp.spec.ts` proves the M6 demo moment through it:
"show critical alerts by host" → `halvard_alerts({severity: "critical"})` renders Halvard's Carbon alert
feed in the chat (only Sev 1 rows, hostnames shown, no network access from the iframe), and Contain on a
host from `halvard_hosts` lands in the audit log as `action.requested` / `approval`, `surface: mcp`,
pending; Sam then sees and rejects it in `facet_approvals`.

## Claude Desktop

Claude Desktop runs local servers over stdio. After `pnpm install`, `pnpm --filter @facet/mcp-server
build:app` and with the gateway running (`pnpm db:up && pnpm dev`), add to `claude_desktop_config.json`
(Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "facet-halvard": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/absolute/path/to/facet-core", "--filter", "@facet/mcp-server", "stdio"],
      "env": { "FACET_MCP_TOKEN": "fct_mcp_dev_analyst_local_only" }
    }
  }
}
```

Restart Claude Desktop, then ask "show critical alerts by host". If the app cannot find `pnpm`, put its
absolute path in `command` (desktop apps do not read your shell profile). Use the soc-lead token in a
second entry to act as Sam and approve from `facet_approvals`.

**Remote connectors** (claude.ai and others that add servers by URL) need the HTTP endpoint on a public
HTTPS URL and OAuth; the development bearer tokens are not suitable for that.

## Limits (POC)

- Verified in the reference host and Playwright, not yet in Claude Desktop (no desktop app in CI); see
  `PLAN.md` M6.
- The app bundle is about 3 MB (about 640 KB gzipped) because it carries React, Carbon and the neutral
  kit. Hosts cache resources, but per-element bundles would be smaller.
- Lists show the first page (100 rows), like the other surfaces.
- The server is stateless (no MCP sessions, no server-sent notifications); element sessions are cached in
  memory per process, so each replica mints its own.
