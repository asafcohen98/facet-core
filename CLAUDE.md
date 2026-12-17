# Facet: project context for Claude Code

## What we are building
Facet turns a SaaS vendor's API (OpenAPI or MCP) plus the vendor's own UI components (or none) into
**secure, embeddable Elements**: UI blocks bound to the vendor's business logic that run inside the
vendor's customers' apps, in anything customers build with AI tools, and inside AI assistants as MCP Apps.
Think "Stripe Elements for any API". First vertical: security vendors.

Facet sits as a **proxy between the vendor's frontend and the vendor's customers**: customers render the
vendor's components wherever they want, and no internal developer maintains that layer. When the API
contract or a component's contract changes, Facet detects it and re-syncs the bindings automatically.

The promise we must prove: **spec + components in, governed elements out, no hand-written glue code,
and no maintenance when contracts change.**

## Core concept: the element manifest
Every exposed element has a versioned `manifest.json`, the single source of truth that the runtime,
gateway, Studio and MCP server all read:
- **Purpose and business context:** what the element is for, when to use it, what the underlying
  business logic does, preconditions, side effects, reversibility and blast radius
  ("Isolating a host cuts all its network traffic except to Halvard; reversible with Release host").
  Drafted from the spec descriptions and vendor docs, approved by the vendor PM.
- **Field classification:** each field tagged (public, internal, PII, secret, security-sensitive).
- **Policies:** rules evaluated on every render and every action (see principle 2a).
- **Ownership and lifecycle:** owner, version, deprecation date, changelog.
The same business context is shown to humans (an "Explain" panel in every element), given to AI
assistants (MCP tool and UI descriptions, so agents use the element correctly), and used by the policy
engine (risk-aware defaults).

## Principles (do not violate)
1. **The model never runs at request time on customer data.** An LLM may suggest mappings at build time;
   a human approves them; runtime binding is deterministic code reading `mapping.json`.
2. **Tokens never reach customer code.** Elements hold a short-lived scoped session issued by the gateway.
   Every write goes through the gateway proxy.
2a. **Every element passes policy checks before it renders, not only before it acts.** Policies are
   configurable per element and evaluated in the gateway: audience (tier, role, account), field
   visibility and masking by classification, row-level scoping, time windows, rate and volume limits,
   export/copy restrictions, surface restrictions (e.g. not inside AI assistants), and data residency.
   An element that fails a check renders a clear "not available" state, never partial raw data.
   Every decision (allow, mask, deny) is logged with the rule that made it.
3. **Deny by default.** Every write action needs an explicit policy: `allow`, `approval` or `block`.
   Destructive verbs (isolate, delete, disable, revoke, wipe, quarantine) default to `approval`.
4. **Labels come from the spec, not from a model.** A button's text and the call it makes are derived
   from the same operation definition, so a UI can never say one thing and do another.
5. **API data is data.** Text from API responses is rendered as text (never HTML) and is never fed back
   into a prompt that can trigger actions.
6. **Self-hostable from day one.** Everything runs from `docker compose up` with no external services
   except the optional build-time LLM call.
7. **Contracts change; embeds don't break.** Customers pin an element version. Non-breaking contract
   changes are re-mapped and rolled out automatically; breaking ones keep the old version serving
   through a compatibility layer until the vendor approves the new mapping.
8. **The Studio's user is a product manager, not a developer.** A developer connects the spec once.
   After that, a PM decides what each customer tier, role or account can see and do. No Studio screen
   requires reading a spec, YAML or code: it speaks in business capabilities ("Contain a host"),
   not endpoints (`POST /hosts/{id}/isolate`).
9. **Exposure is a pricing lever.** Exposure rules are per tier / role / account, so vendors can package
   capabilities (e.g. "contain from your own tools" on Enterprise only).
10. **English-first.** All UI, docs and demo content in English; leave room for i18n and RTL later.
11. **Framework-agnostic delivery.** One element core; thin generated wrappers for React, Vue, Angular,
   plain HTML (`mount.js`) and a sandboxed iframe. No one is forced to adopt Web Components.

## Security and scale baseline (day one, not "later")
Facet will hold the keys to security tools. It must be built like one.

**Security**
- `docs/threat-model.md` (STRIDE per component), updated at the end of every milestone.
- Tenant isolation enforced server-side on every query from the signed session's tenant id. Tenant-escape
  tests (one tenant trying to read another's data through every endpoint) run in CI and must always pass.
- Upstream credentials encrypted with per-tenant envelope encryption behind a pluggable KMS interface
  (local file KMS for the POC; Vault / cloud KMS adapters later). Never logged, never sent to the browser.
- Studio sign-in via OIDC. Element sessions: short-lived JWTs (5 to 15 min) bound to tenant, audience,
  element list and surface, with a revocation list.
- Elements served from a separate origin with strict CSP, sandboxed iframes, Trusted Types and
  `postMessage` origin checks.
- Supply chain: pinned lockfile, SBOM (CycloneDX), dependency and secret scanning, SAST (Semgrep) and a
  DAST baseline in CI; non-root distroless images, signed with cosign.
- Audit log is hash-chained and exportable to a SIEM (syslog and OpenTelemetry).

**Scale**
- Gateway and MCP server are stateless and scale horizontally. State lives in Postgres (tenants,
  manifests, mappings, audit) and Redis (session revocation, rate limits, cache).
- Budgets: policy decision p95 under 10 ms; gateway overhead p95 under 30 ms.
- Protect upstream APIs: many customer embeds must not overload a vendor API. Per-tenant caching with
  short TTL and ETags, request coalescing, per-upstream rate limits matching the upstream's own limits,
  circuit breakers and backpressure.
- OpenTelemetry traces, metrics and logs everywhere; health and readiness endpoints.
- Deploy with `docker compose` for the POC and a Helm chart for Kubernetes with autoscaling.
- Data residency tag per tenant in the schema from the start, even if the POC runs one region.

## Stack
- TypeScript everywhere, Node 20+, pnpm workspaces, strict TS, ESM.
- Fastify for servers, Vite for front ends, Vitest for tests, Playwright for end-to-end and screenshots.
- `@anthropic-ai/sdk` for build-time mapping suggestions. Model from env `FACET_MODEL` (default `claude-sonnet-5-5`).
- MCP: the official TypeScript SDK and the MCP Apps extension SDK (`@modelcontextprotocol/ext-apps`).
  Read their current docs before writing MCP code; do not guess APIs.
- **Facet's own design system (Studio and neutral elements): Mantine** (`@mantine/core`, `@mantine/charts`,
  `@mantine/dates`, `@mantine/notifications`, `@mantine/spotlight`; MIT). Chosen because theming is
  token-only (`createTheme` → CSS variables applied to `:root` and `:host`, so it works inside shadow roots),
  it has 100+ components, ships plain CSS files (no runtime CSS-in-JS), and supports RTL.
- **Security-grade visualisation: Apache ECharts** for what security products need beyond basic charts:
  large time series, alert timelines, heatmaps (MITRE matrix), graphs (attack paths, asset topology),
  sankey and gauges. Themed from the same tokens.
- **Data-dense tables: TanStack Table + TanStack Virtual** (headless, MIT) rendered with Mantine styles,
  for 100k-row alert and asset tables with sorting, filtering, grouping, column pinning and selection.
- **Tokens are the only customisation surface.** `packages/tokens` holds Facet tokens in W3C Design
  Tokens (DTCG) JSON and generates: a Mantine theme, an ECharts theme and plain CSS variables. A vendor
  with no design system changes a handful of tokens; a vendor with tokens imports them; nobody forks
  components.
- Demo vendor design system: IBM Carbon (`@carbon/react`, Apache-2.0), deliberately different from
  Facet's own, to prove Facet can render a vendor's existing components.
- Add dependencies with `pnpm add` so versions resolve to the latest stable release and get pinned in
  the lockfile; never hand-write version numbers.

## Repo layout
```
packages/
  tokens/             DTCG design tokens → Mantine theme, ECharts theme, CSS variables
  ui/                 Facet's neutral element kit: Mantine + ECharts + TanStack Table, token-themed
  spec-parser/        OpenAPI 3.x → resource model (lists, details, actions, field kinds)
  contracts/          extract component contracts (props, events) from TS / react-docgen / Storybook
  mapper/             spec fields ↔ component props; heuristics + LLM suggestions + confidence
  sync/               watch spec + component versions, diff contracts, re-map, classify breaking changes
  runtime/            element core: fetch via gateway, bind with mapping.json, render, emit actions
  wrappers/           generated React / Vue / Angular / mount.js / iframe entry points
  gateway/            sessions, proxy, policy engine, approvals, hash-chained audit log
  mcp-server/         exposes each element as an MCP App tool (ui:// resource)
apps/
  studio/             vendor console: connect spec, pick components, review mapping, policies, preview, audit
  demo-vendor-api/    mock security vendor API + OpenAPI spec + seeded data (fictional "Halvard Security")
  real-targets/       docker setups for real open-source security tools used as upstreams (Wazuh, DefectDojo)
  demo-vendor-ui/     the vendor's own component library, built on Carbon
  demo-customer/      customer apps: React app and a plain HTML page
specs/                OpenAPI specs used in tests (Halvard + one large real public spec)
docker-compose.yml
```

## Conventions
- Small, pure functions in packages; side effects only in apps and servers.
- Every package has unit tests; every milestone ends with a Playwright test that proves its demo moment.
- Fictional companies only in demo data (Halvard Security, Acme Bank). Never use a real vendor's
  name, logo or branding in UI or demo content. Real open-source tools (Wazuh, DefectDojo) may be
  named as connected upstreams, described factually, with no implied partnership.
- After each milestone: update `PLAN.md` status, run `pnpm test`, and save screenshots to `docs/shots/`.
