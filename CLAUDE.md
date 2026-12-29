# Cordon: project context for Claude Code

## What we are building
Cordon (repo and packages still named facet) is **self-hosted agent integration infrastructure for SaaS**:
the layer a SaaS company runs next to its APIs to take its product into its customers' AI agents (a
customer's copilot, an MCP client, a partner agent). It sits between those agents and the company's
**existing** stack, and makes the company's own rules hold when an agent renders UI or takes an action.
Position it as developer infrastructure, not a security product: roles, plans, approvals and activity
history are platform features, and security is a quality of the product, not its category.

Cordon does **not** rebuild auth, permissions, feature flags or business logic. Companies already have
those. Cordon connects to them through thin adapters, and enforces a declarative manifest on every
render and every action.

The promise we must prove: **the agent sees only what this user may see, can only do what this user may
do, every click is re-checked server-side, and we can show afterwards exactly what the agent saw.**

## Core pieces
1. **Bring-your-own-stack adapters** (`packages/adapters`): interfaces + mock implementations.
   - `AuthAdapter`: verify the company's token → principal (tenant, user, roles, attributes); `check`
     a permission (RBAC/ABAC, shaped like Okta / Permit / OPA).
   - `FlagsAdapter`: per-tenant / per-user flag values. The real one is **OpenFeature** (CNCF), run
     against flagd in the demo, so LaunchDarkly / Statsig / Unleash plug in through their providers.
   - `BackendAdapter`: the company's existing REST / MCP endpoints (`read`, `execute`).
2. **Mapping manifest** (`packages/manifest`): one YAML registry binding each widget, field and action
   to those signals (permission, roles, flag) and to action rules on the real input
   (e.g. refund > $500 → manager approval). Structured conditions only, no expression eval.
   Rules that need history or cross-record state are **delegated**: `delegate: { op: checkRefundVelocity }`
   asks a decision op in the company's backend, and Facet enforces and records its answer. The
   boundary: Facet decides what is decidable from identity, roles, flags, the one record and the input;
   everything else stays in the backend, which remains the final authority.
3. **Dual-gate enforcement** (`packages/engine`, pure, no HTTP):
   - **Render Gate**: resolve context through the adapters → read via the backend → redact per the
     manifest → `UiPayload` + one short-lived signed **capability token** per allowed action.
   - **Action Gate**: verify the token → re-resolve context (roles and flags may have changed) →
     re-check permission, flag and rules on the real input → execute | approval | block.
4. **"What they saw" audit log**: hash-chained per tenant; every render and action records the exact
   redacted payload (by hash, stored beside the chain), the resolved roles / flags / rules, and the outcome.
5. **Protocol-agnostic core**: the engine speaks only the internal JSON UI contract
   (`packages/contract`). `packages/proxy` serves it over HTTP; `packages/mcp-apps` exposes it as MCP Apps.

## Principles (do not violate)
1. **Bring your own stack.** Never add a user store, role store or flag store to Facet. Mocks live in
   `packages/adapters/src/mock` and exist only for the demo and tests.
2. **Fail closed.** No manifest entry → not rendered. No capability → not executed. A condition on a
   missing field is false. Unknown fields never leave the proxy.
3. **Redact before it leaves.** The agent / host receives only the redacted payload. Never send a field
   and hide it in the client.
4. **Re-check every action server-side.** The Action Gate trusts only the capability token and the
   input; it re-resolves identity, permissions and flags from the adapters on every call, with no cache.
   The Render Gate may use short caches (local JWT verification, the flag SDK's local state).
5. **Capability tokens**: EdDSA JWT, 90 s, single-use (`jti`), bound to tenant, user, widget, action,
   record id and render id. Never the company's credentials.
6. **The model never sees records by default.** MCP tool results carry the decision text; record data
   reaches the model only for fields marked `toModel: true` in the manifest.
7. **API data is data.** Render text as text, never HTML. Never feed response text into a prompt that
   can trigger actions.
8. **Self-hostable.** Everything runs locally with no external service.
9. **English-first** UI and docs.

## Stack (one of each, leading libraries, little customisation)
- TypeScript everywhere, Node 22, pnpm workspaces, strict TS, ESM. Packages export TS source.
- Server: Fastify. Validation: zod. Tokens: jose. YAML: yaml. Tests: Vitest; e2e: Playwright.
- MCP: official TypeScript SDK + MCP Apps (`@modelcontextprotocol/ext-apps`).
- **UI: shadcn/ui only** (Tailwind v4 + Radix) with the Cordon tokens in `packages/ui/src/styles.css`:
  dark by default, flat 1px hairlines, crisp radii, monospace for policies, hashes and latency, gate
  states as 11px uppercase mono pills. No glows, gradients or heavy shadows. No second component library.
  The rules (tokens, primitives, console compositions, no raw elements or colours) are in
  `packages/ui/DESIGN_SYSTEM.md`, and `apps/console/src/design-system.test.ts` enforces them.
- Add dependencies with `pnpm add` (resolved and pinned in the lockfile); never hand-write versions.

## Repo layout
```
packages/
  contract/    internal JSON UI contract (zod)
  adapters/    AuthAdapter, FlagsAdapter, BackendAdapter + mocks + REST backend
  manifest/    YAML manifest schema, loader, conditions
  engine/      context, render gate, action gate, capability tokens, redaction, approvals, audit
  proxy/       Fastify HTTP server around the engine
  mcp-apps/    MCP Apps adapter on top of the contract
  ui/          shadcn/ui components + WidgetView (renderer of UiPayload), Cordon tokens
apps/
  billing-api/ mock company backend (REST): customers, invoices, refunds
  console/     demo harness + manifest admin (shadcn)
  mcp-host/    reference MCP Apps host (the external agent)
config/        manifest.billing.yaml, mock-stack.yaml
```

## Go-to-market framing
Same architecture for internal employee-facing agents (support / ops copilots: the wedge) and external
customer-facing agents. Only the IdP and the surface differ.

## Testing (TDD, vertical slices)
Tests live at these seams only, through public interfaces:
- `engine`: `render(...)` and `act(...)` with the mock adapters.
- `manifest`: `loadManifest(yaml)` accepts / rejects.
- `proxy`: HTTP routes via `fastify.inject`, including the **bypass suite** (prompt-injected agent).
- `mcp-apps`: tools through an in-memory MCP client.
- `console`: one Playwright test of the demo script.
Red before green; one slice at a time.

## Conventions
- Small, pure functions in packages; side effects only in apps and servers.
- Fictional companies only in demo data (Northwind, Globex).
- After each milestone: update `PLAN.md` status and run `pnpm test`.
