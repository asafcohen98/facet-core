# Facet pivot: GenUI Mapping & Enforcement Proxy

Status: decisions locked by Asaf on 2026-12-21; no code written yet, build starts on his go. Based on `facet-core` branch `claude/pensive-noether-htyhz9` at `09251e4` (M0 to M6 done) and `claude/studio-ux-m7a` at `4455059`.

## 1. The shape in one picture

```
External agent / MCP host
        │  (MCP Apps tool call, or plain HTTP)
        ▼
 mcp-apps adapter  ──►  proxy (Fastify)  ──►  engine (pure, protocol-agnostic)
                                                 │ 1 resolve context  ◄── AuthAdapter (JWT, RBAC/ABAC)
                                                 │                    ◄── FlagsAdapter (per tenant/user)
                                                 │ 2 manifest rules (YAML)
                                                 │ 3 Render Gate: read via BackendAdapter → redact → UI payload
                                                 │    + short-lived signed capability token per allowed action
                                                 │ 4 Action Gate: verify token → re-resolve context → re-check
                                                 │    rules on the real input → execute / approval / block
                                                 └ 5 audit: hash-chained entry + exact rendered snapshot
```

The agent never talks to the company's backend. It gets an already-redacted JSON UI payload and opaque capability tokens. Every click comes back through the Action Gate, which trusts nothing from the client except the token and the input, and re-checks everything server-side.

## 2. Keep / change / remove (current code)

Good news: most of the hard security work from M3 to M6 is exactly what the Render Gate, Action Gate and audit need. What goes is the "generic generator" half (spec→component mapping, contract sync, generated wrappers) and the security-vendor demo.

Note: the current code has no auth or flag system of its own. The pieces that play that role and must be replaced by adapters are: `tenants.tier` (used as a flag), roles taken from a session the vendor backend mints with a vendor key (`POST /v1/sessions`), and `approvers` in `config/policies/*.yaml`.

### Keep (move, little change)
| Today | Becomes | Why |
|---|---|---|
| `gateway/core/render.ts`: `projectRecord`, `shapeList`, masks, row scopes, fail-closed conditions, `readPath`, `toCsv` | `engine/redact.ts` | This is the redaction engine. Only its input changes (context from adapters instead of tier/session). |
| `gateway/core/approvals.ts` (request hash, Ed25519-signed decision, no self-approval, expiry) | `engine/approvals.ts` | The $500 manager-approval flow as is. |
| `gateway/core/audit.ts` (per-tenant hash chain, verify) | `engine/audit.ts` | Add the rendered snapshot (see 4). |
| `gateway/core/keys.ts`, `canonical.ts`, `kms.ts` | `engine/` | Signing for capability tokens; canonical JSON for hashes. |
| `gateway/upstream/*` (HTTP client, per-upstream limiter, registry) | `adapters/backend/rest.ts` | The real REST BackendAdapter, with rate limits and backpressure. |
| `gateway/stores/*`, migrations 0001 and 0002 (RLS, app role) | `proxy/stores` | Tenant isolation stays server-side. |
| `tests/tenant-escape` | same | Extend with bypass cases (section 3). |
| `mcp-server`: MCP Apps plumbing (app tool + `ui://` resource, app-only `facet_gateway` tool, iframe with `connect-src 'none'`, bearer, origin allowlist, stdio) | `mcp-apps/` | Same plumbing, but tools come from manifest widgets and identity comes from the AuthAdapter. |
| `apps/mcp-host` (reference MCP Apps host + sandbox) | same | Plays the "external customer agent" in the demo. |

### Change (reshape)
| Today | Becomes |
|---|---|
| `runtime/manifest.ts`: one manifest per upstream resource, field classification, `Audience` = tier/role/account | `manifest/schema.ts`: one YAML registry of widgets; fields and actions bound to external signals (permission, roles, ABAC attributes, flag), plus action rules on the real input (`amount > 500 → approval`). Reuse the zod style and fail-closed conditions. |
| `gateway/core/policy.ts` `decideAction` (role + audience + time window) | `engine/action-gate.ts`: same deny-by-default order, plus flags, permission check through AuthAdapter, input conditions, record-bound limits. |
| `gateway/core/sessions.ts` (15-min element session JWT) | `engine/capability.ts`: per-action token, 60–120 s, bound to tenant, user, widget, action, record id and render id, single-use (`jti` in Redis). The long session disappears; identity is the company's own token, verified by the AuthAdapter. |
| `Viewer` (tier and residency from the tenants table) | `engine/context.ts`: `Context` = principal (tenant, user, roles, attributes) + resolved flags, built from adapters on every render and every action. |
| `gateway/server.ts` (840 lines) | `proxy/routes/*`: render, actions, approvals, audit (+ live stream), admin manifest. Vendor-key session minting goes away. |
| `runtime/element` (ElementView binds data to a vendor component via `mapping.json`) | `ui/` renderer of the internal JSON UI contract: table, detail, form, action button, approval inbox, "not available". |
| `apps/studio` | `apps/console`: admin (manifest editor + preview as role/tenant) and the live demo harness, one app. |

### Remove (deleted on the pivot branch, still in git history)
- `packages/contracts`, `packages/mapper` (LLM spec↔component mapping), `packages/sync` (contract sync), `packages/wrappers` (React/Vue/Angular/mount.js/iframe generation), `packages/tokens` Halvard set.
- `apps/demo-vendor-ui` (Carbon), `apps/real-targets` (Wazuh, DefectDojo), `apps/demo-vendor-api` Halvard routes, `apps/demo-customer` (Acme Bank).
- `config/{components,mappings,manifests,policies}/halvard`, `specs/` (Halvard, Wazuh, DefectDojo, Keycloak, recordings, releases).
- Concepts: `tenants.tier` (replaced by flags), the gateway compatibility layer and element version pins (M4b), manifest draft generation.
- Park, not delete: `packages/spec-parser` (useful later to import a company's OpenAPI into the manifest editor; not on the demo path).

## 3. Minimal file structure

```
packages/
  contract/            internal JSON UI contract (zod), the only thing renderers and protocol adapters know
    src/ui.ts          UiPayload { renderId, widget, kind, title, fields[], rows|record, actions[{id,label,capability,inputSchema}], notices[] }
    src/index.ts
  adapters/            Bring-Your-Own-Stack: interfaces + mocks
    src/auth.ts        AuthAdapter { verify(token) → Principal; check(principal, permission, resource) → {allow, reason} }
    src/flags.ts       FlagsAdapter { evaluate(tenantId, userId, keys) → Record<string, boolean|string> }
    src/backend.ts     BackendAdapter { read(op, params, ctx); execute(op, input, ctx) }
    src/mock/auth.ts   mock IdP (issues JWTs) + RBAC table, Okta/Permit/OPA-shaped
    src/mock/flags.ts  in-memory flags, changeable at runtime (the harness flips them)
    src/backend/rest.ts  real REST adapter (moved from gateway/upstream)
  manifest/
    src/schema.ts      zod schema for the YAML registry (+ generated JSON Schema for the editor)
    src/load.ts        parse, validate, cross-check ops/flags/permissions the adapters know
  engine/              pure enforcement core, no HTTP, no MCP
    src/context.ts     resolve Context from adapters
    src/render-gate.ts manifest + context + backend read → redacted UiPayload + capability tokens
    src/action-gate.ts token + input → re-resolve → re-check → execute | approval | block
    src/capability.ts  issue/verify capability tokens
    src/redact.ts      (from gateway/core/render.ts)
    src/approvals.ts   (from gateway)
    src/audit.ts       (from gateway, + snapshot)
  proxy/               Fastify server around the engine (was gateway)
    src/server.ts      POST /v1/render, POST /v1/actions, /v1/approvals/*, GET /v1/audit, GET /v1/audit/stream (SSE), /v1/admin/manifest
    src/stores/        Postgres + Redis + memory (kept)
  mcp-apps/            MCP Apps adapter on top of the contract (was mcp-server)
    src/tools.ts       one app tool per widget; model sees decision text, not records (default)
    app/               iframe app that renders a UiPayload through the host bridge
  ui/                  React renderer of UiPayload (used by the MCP app and the console)
apps/
  billing-api/         mock company backend (tiny Fastify REST: customers, invoices, refunds) reached via the REST adapter
  console/             Admin (manifest editor + preview as tenant/role) and Demo harness (tab)
  mcp-host/            kept: reference MCP Apps host = the external agent
config/
  manifest.billing.yaml
  mock-stack.yaml      tenants, users, roles, permissions, flags, seed invoices
db/migrations/0004_audit_snapshots.sql
tests/
  tenant-escape/       kept
  bypass/              prompt-injected agent cases (below)
e2e/pivot-demo.spec.ts
docs/architecture.md, docs/threat-model.md (rewritten for the proxy)
```

Bypass tests the demo and CI must show blocked server-side: action with no token; replayed token; token from tenant A used in tenant B; record id swapped after render; amount raised above the rendered max; flag turned off after render; role downgraded after render; Viewer forging a Support action; Support approving their own refund; agent calling the backend op directly by name.

## 4. Audit record ("what they saw")

Each render and action writes one chained entry: `{ renderId, actor, tenant, widget, context: {roles, attributes used, flags with values}, decisions: [{rule, outcome}], snapshotHash, outcome }`. The exact post-redaction `UiPayload` is stored in `audit_snapshots` keyed by its hash; the chain covers the hash. Actions link back to the `renderId` in their token, so the log can answer "what exactly did this agent see when it clicked Refund for $740?".

## 5. Demo scenario manifest (sketch)

Tenants
- **Orbitly** (flags: `refunds_v2: on`, `credits_panel: on`)
- **Kestrel Labs** (flags: `refunds_v2: off`, `credits_panel: off`)

Roles: `viewer`, `support`, `finance_manager`.

```yaml
version: 1
widgets:
  invoices:
    title: Invoices
    kind: table
    source: { backend: billing, op: listInvoices }
    requires: { permission: invoices:read }          # AuthAdapter decides; manifest never lists users
    fields:
      number:      { label: Invoice }
      customer:    { label: Customer }
      email:       { label: Email,   show: { roles: [support, finance_manager] }, otherwise: mask }
      card_last4:  { label: Card,    show: { roles: [finance_manager] },          otherwise: hide }
      amount_paid: { label: Paid }
      status:      { label: Status }
    actions:
      refund:
        label: Refund
        execute: { backend: billing, op: createRefund }
        requires:
          permission: refunds:create
          flag: refunds_v2                            # off in Kestrel Labs: the button never renders
        input:
          amount: { type: number, min: 0.01, max: { from: record.amount_paid } }
          reason: { type: string, maxLength: 200 }
        rules:                                        # first match wins; checked at render AND on the click
          - id: over-paid
            when: { input.amount: { gt: { from: record.amount_paid } } }
            decision: block
          - id: big-refund
            when: { input.amount: { gt: 500 }, not: { roles: [finance_manager] } }
            decision: approval
            approvers: { roles: [finance_manager] }
        default: allow
  credits:
    title: Account credits
    kind: detail
    requires: { permission: credits:read, flag: credits_panel }
    source: { backend: billing, op: getCredits }
```

Mock RBAC: `viewer` → `invoices:read`; `support` → + `refunds:create`; `finance_manager` → + `credits:read`, approves refunds.

What the harness shows for the same request "show me invoices for ACME-114 and refund $740":
- Viewer: email masked, no card, no Refund button; a forged refund → blocked (no capability).
- Support in Orbitly: email clear, card hidden; refund $740 → pending approval; $120 → executed.
- Support in Kestrel Labs: no Refund button (flag off); forged call → blocked by `requires.flag`.
- Finance Manager in Orbitly: everything visible; $740 → executed; can approve Support's request, not their own.
- Flip `refunds_v2` off mid-session, then click the still-rendered button → blocked server-side.

Harness layout: left, controls (tenant, role, flags toggles, "attack" buttons from section 3); middle, what the agent sees (rendered widget + raw payload, diffed against an unredacted view for the presenter); right, live audit feed with verify-chain status.

## 6. Decisions (locked 2026-12-21: each recommendation below is the decision)

1. **UI kit for console and widgets**: shadcn (your Studio choice, aqua) or Mantine (today's `packages/ui`). → shadcn + TanStack Table everywhere; retire Mantine and ECharts for the POC.
2. **Capability token format**: EdDSA JWT (already used), PASETO v4.public, or Biscuit (attenuable). → EdDSA JWT, 90 s, single-use `jti` in Redis; Biscuit is a good roadmap item.
3. **Rule language**: structured YAML conditions (no eval), CEL, or delegate to OPA/Rego. → structured now (same as today's conditions); CEL/OPA as an adapter later.
4. **Does the agent's model see record data?** Today: never. → keep model-blind by default, with a per-field `toModel: true` opt-in in the manifest, so the agent can reason over e.g. invoice status but never email or card.
5. **Snapshot retention**: full redacted payload in Postgres (hash in the chain), or hash only. → full payload, with per-tenant retention and the option to purge payloads while keeping hashes.
6. **Mock backend**: in-process or a tiny separate REST service. → separate service, so the demo proves "your existing REST endpoints" through the real REST adapter.
7. **Where**: new branch off `claude/pensive-noether-htyhz9` with the removals in one commit, or a fresh repo. → new branch `claude/proxy-pivot`, rewrite `CLAUDE.md` and `PLAN.md` first.

## 7. Suggested build order
P0 branch, deletions, new CLAUDE.md/PLAN.md · P1 contract + adapters + mocks + manifest schema · P2 Render Gate + redaction + audit snapshots · P3 Action Gate + capability tokens + approvals + bypass tests · P4 MCP Apps adapter · P5 console (harness + admin) · P6 e2e of the demo script and threat model.

## 8. Pressure test (2026-12-21) and what changed

1. **Proxy vs in-house middleware.** The proxy's guarantees: the agent-facing process cannot reach the backend or its credentials (only redacted payloads and signed capabilities); one enforcement point across agent protocols; tamper-evident evidence that application code cannot rewrite. The engine stays a pure library so an embedded SDK mode can come later.
2. **Manifest drift.** Fail closed: a field the manifest does not list never leaves. Later, `facet manifest check` in CI compares ops, fields, flags and permissions with OpenAPI and flags new fields for a decision. Deferred out of the POC.
3. **Business-logic boundary.** Facet decides what is decidable from identity, roles, flags, the one record and the input. History, cross-record state and workflows stay in the backend; `delegate` rules ask a backend decision op (demo: `checkRefundVelocity`) and Facet enforces and records the answer. The backend stays the final authority.
4. **One real adapter.** OpenFeature, with flagd in in-process file mode for the demo.
5. **Latency.** Render: local JWT verification, flag SDK local state, permission checks in parallel; capability minting is local signing. Action: always fresh, no cache. Open screens: short token lifetime now; push revocation on flag / policy events later. The console shows proxy overhead in ms.
6. **Internal vs external.** Same architecture; internal support / ops copilots are the likely wedge.
7. **Scope.** Week 1 must-haves: engine, OpenFeature, REST billing backend, MCP Apps adapter end to end, console harness with Verify / Tamper. Cut: manifest editor (read-only panel instead), credits widget, Postgres / Redis, approval inbox beyond one Approve button, SDK mode, manifest check.
