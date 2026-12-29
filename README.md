# Cordon

Self-hosted **agent integration infrastructure for SaaS**. Cordon is the layer a SaaS company runs next
to its own APIs to take its product into its customers' AI agents (Claude, ChatGPT, Copilot, or
generative UI in its own app): its own UI components, actions and business rules, without rebuilding
them for every agent.

Cordon reuses what the company already runs: its sign-in, roles and policy, feature flags and plans, and
backend APIs. Every screen and every action an agent gets follows the same rules as the company's own
UI, actions that need approval wait inside the company's app, and each customer gets a history of what
was shown and done.

See [CLAUDE.md](CLAUDE.md), [PLAN.md](PLAN.md) and [docs/architecture.md](docs/architecture.md). To put
it next to your own product, start with [docs/onboarding.md](docs/onboarding.md).

## Quick start

Requires Node 22+ and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm dev     # billing API, proxy, MCP Apps adapter, reference MCP host, console
pnpm test    # unit, integration and bypass tests
pnpm e2e     # Playwright: the demo script in the console
```

| Service | URL |
|---|---|
| Console (live harness) | http://127.0.0.1:5173 |
| Cordon proxy | http://127.0.0.1:4000/healthz |
| MCP Apps adapter (`POST /mcp`) | http://127.0.0.1:4100/healthz |
| Billing API (the company's backend, fictional) | http://127.0.0.1:4200/healthz |
| Reference MCP Apps host | http://127.0.0.1:5177 |

Feature flags are evaluated through OpenFeature with flagd reading `.facet/flags.json`; the console
writes that file when you flip a flag (flagd picks the change up within a few seconds).

## The demo
Tenants Northwind and Globex; roles Viewer, Support, Finance Manager; refunds over $500 need a
finance manager; a third refund for a customer within 24 hours goes to approval by the backend's own
velocity check. A second widget, Account credits, has its own action from the same manifest: Support can
issue a credit up to $100 directly, and a larger one waits for a finance manager. See the demo script in
[PLAN.md](PLAN.md).

The Manifest tab edits the mapping manifest: who sees which field, rule decisions and thresholds, or the
YAML itself. One admin proposes the change, a second one approves it (never their own), and the proxy
applies it to the next render and action and records it, with the full text, in each tenant's audit
chain. A version that was in force can be restored in one click.

`pnpm manifest:check` compares the manifest with the backend's own OpenAPI file
(`apps/billing-api/openapi.yaml`) and runs in CI: a field the backend starts returning fails the build until
the manifest maps it or lists it as `withheld`, and so does a renamed field, a removed operation or an
input the backend no longer takes. The Manifest tab shows the same check as you edit.

Open screens can follow changes: when a flag, the policy or the manifest changes, the proxy's change feed
(`/v1/changes`) moves and the widget renders again, so a button that is no longer allowed disappears by
itself, in the console (the "Push changes to open screens" switch) and in an MCP host.

## Embed it in your own app
The same widget, with the same gates and audit log, can sit inside the company's own web app.
`@facet/embed` is a small client for the proxy and a React component:

```tsx
const cordon = createCordonClient({ url: CORDON_URL, getToken: () => auth.currentToken(), surface: 'support-desk' });
<CordonWidget client={cordon} widget="invoices" params={{ customer }} live />
```

`apps/support-desk` is a demo company's own support desk built this way (port 5179), shown in the
console's "In the company's own app" tab. The page holds no access rules; `live` re-renders it when a
role, policy or flag changes.

## Your own stack
`FACET_AUTH=oidc` connects the proxy to your IdP (Okta, Auth0, Entra ID, Keycloak or any OpenID Connect
provider) instead of the demo's: see [docs/connect-your-idp.md](docs/connect-your-idp.md). Flags come
from your flagd file or service through OpenFeature, and business operations from your REST API
(`BILLING_URL`, mapped in `packages/adapters/src/mock/stack.ts` for the demo). `FACET_POLICY=opa` asks
Open Policy Agent for roles and decisions on every call, `FACET_POLICY=cerbos` a Cerbos PDP and `FACET_POLICY=permit` a Permit.io PDP. `FACET_STORE=postgres` with `DATABASE_URL` keeps
the audit log, approvals and used capabilities in Postgres: the audit table refuses updates and deletes,
and each tenant's chain is extended under a lock, so several proxies can share one database. They also
share a change bus (LISTEN/NOTIFY), so an open screen follows a role taken away whichever proxy it talks
to; `FACET_CHANGES_HOOK_SECRET` turns on the hook your IdP calls when roles change.
`FACET_CAPABILITIES=redis` with `REDIS_URL` checks single-use capabilities in Redis for high click rates;
if Redis does not answer, the click is refused, never run twice.
