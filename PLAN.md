# Cordon POC: work plan (proxy pivot)

The design is in [docs/architecture.md](docs/architecture.md). The earlier "spec + components in,
elements out" plan (M0–M6) lives in git history on `claude/pensive-noether-htyhz9`; its security core
(redaction, signed approvals, hash-chained audit, signing keys, MCP Apps plumbing) is reused here.

## Week 1: everything the demo needs, end to end
| Milestone | Status | Notes |
|---|---|---|
| P0 Branch, removals, new CLAUDE.md / PLAN.md | done | |
| P1 Contract, adapters (mock auth, OpenFeature + flagd, REST backend), manifest with `delegate` rules | done | flagd file flip picked up in about 3 s |
| P2 Engine: Render Gate, Action Gate, capability tokens, approvals, audit with snapshots, Verify / Tamper | done | fresh on action; render uses local JWT verification and the flag SDK's state |
| P3 Proxy HTTP server + mock billing API (REST, incl. `checkRefundVelocity`) | done | bypass suite over HTTP; overhead about 5 ms per render in a live run |
| P4 MCP Apps adapter + reference host, one surface working end to end | done | model sees only `toModel` fields; tested through an MCP client |
| P5 Console harness: tenant / role / flag switches, agent view, attack buttons, Approve, live audit with Verify / Tamper, proxy overhead in ms, read-only manifest panel | done | shadcn only, Cordon brand |
| P31 Cordon as the vendor's infra: the whole setup in one file (`cordon.yaml`, `CORDON_STACK`: frontend and framework, API and its auth, sign-in, policy, flags, store, AI hosts, activity log), secrets only as `${ENV}` references, the environment still winning; the console's Stack page (each part checked now, download as one file, written from the environment for older installs), Connect a widget (what the API offers, a draft of its rules with safe defaults proposed for a second admin, then the `widget:extract` command and CI step for the vendor's own component), Integrations with the MCP address and customers' collectors, and Logs (every customer's log verifies and counts, no contents). Vendor admins only; a customer's admin gets 403. e2e covers the flow | done | hosted Cordon (we run it) waits for a first customer |
| P32 Any API, any stack: an API's description from an OpenAPI 3 or Swagger 2.0 file, its URL, `auto` (the running service, at the paths FastAPI, Spring, ASP.NET Core, NestJS, Swashbuckle, Django and PostgREST serve it on) or a GraphQL schema (file, or introspection of the endpoint), all read as OpenAPI 3; GraphQL queries and mutations run through the same backend adapter; a BFF and third-party APIs under `apis`, operations named `name.operationId`, each with its own address, description and credentials, and no tenant or user headers to a third party unless `identity: true`. The contract check reads every API at once | done | e2e on real open-source products with a UI and APIs (next) |
| P30 `widget:extract` for Angular: the command reads an Angular root (`bootstrapApplication` or a browser platform) and starts the app as it is, so its root providers (router features, `HttpClient`, TanStack Query, services, tokens) stay; `@angular/router` resolves to a module whose `provideRouter` and `RouterModule.forRoot` get one route, the widget at its page, and an in-memory location, and the layout around the outlet is hidden. An Angular CLI app with no Vite config is built with Analog's plugin from its own dependencies, with the tsconfig and global styles from `angular.json`. `apps/watchpost-angular` gets the same browser check and self-check in CI | done | Analog's file routes not yet |
| P29 `widget:extract` for Svelte: the command reads a Svelte root (`mount(App, ...)`) and mounts the app as it is, so the providers in `App.svelte` (Svelte Query, contexts) stay; every import of `svelte-spa-router` gets a stand-in `Router` that shows only the widget with its page's params and hides the layout around it, the module's other exports being the real ones; an app with no router gets the widget in place of `App`. `apps/watchpost-svelte` (svelte-spa-router, a store, Svelte Query, a theme context) gets the same browser check and self-check in CI | done | SvelteKit not yet |
| P28 `widget:extract` for Vue: the command reads a Vue root (`createApp(...).mount(...)`), keeps its plugins and start-up code, puts the widget in place of `App.vue`, and gives the app's own `createRouter` a memory history at the widget's page (a `vue-router` shim at build time, so guards and `router.isReady()` still work); `--main` found by name, `#Export` optional for a single-file component. `apps/watchpost-vue` (vue-router, Pinia, Vue Query, a theme plugin) gets the same browser check and self-check in CI as the React Watchpost | done | Svelte and Angular next if a vendor asks |
| P27 Richer action inputs: `choice` (a picker over `options`) and `boolean` (a switch) next to number and text, in the manifest, the contract and `WidgetView`; the Action Gate takes only a listed option and a real true or false (`input:not-an-option`, `input:invalid`); the generator drafts them from a string `enum` and a boolean; the contract check fails on an option the API does not take. Demo: Issue credit asks Kind (goodwill, outage, billing error) and Email the customer, and goodwill credits over $50 need a finance manager | done | 18 public APIs still pass; their drafts hold 29 pickers and 51 switches |
| P26 Per-employee MCP sign-in: Cordon's OAuth broker (`packages/oauth-broker`: dynamic client registration, PKCE S256, `resource` binding, consent screen, sign-in through the company IdP, refresh rotation with replay detection, RFC 8693 token exchange), MCP server protected-resource metadata and 401 challenge, proxy trusts company IdP and broker by issuer; integration test with the MCP SDK's OAuth client; `docs/mcp-sign-in.md`, broker image and Helm template | done | broker state in memory (one replica) |
| P25 Admin console with SSO: admins sign in with the company's IdP (OIDC code flow with PKCE, `VITE_CORDON_OIDC_*`), `/v1/admin/me`, `/v1/admin/audit` (own tenant with `cordon:audit.read`, any with `cordon:audit.read.all`, paged, verified), `/v1/admin/audit/:seq/snapshot` (the viewing is logged), manifest review in the same screens; a test OIDC provider (`apps/test-idp`) and an e2e that signs in through it | done | demo harness gets an Admin console tab |
| P24 Security basics: per-caller rate limits (actions tighter), trusted-proxy setting, logs with route and status only (tokens, cookies, query strings, bodies, addresses kept out), purge of old render snapshots with the chain still verifying, optional AES-256-GCM snapshot encryption with key rotation, threat model brought up to date | done | pilot item 5; limits are per instance |
| P23 Packaging: Dockerfile with proxy, MCP and console targets (non-root, read-only root filesystem), Helm chart `deploy/helm/cordon`, CI builds the images, starts the proxy and lints and renders the chart, `docs/operations.md` | done | pilot item 3 |
| P22 Signing key rotation: each instance signs with one key and accepts extra public keys (`CORDON_SIGNING_KEY`, `CORDON_SIGNING_ALSO_ACCEPT`), capabilities and approval signatures carry the key id, `/.well-known/jwks.json`, `pnpm keys:new` | done | pilot item 4; KMS-held keys later |
| P21 Backend from configuration: operations from the backend's OpenAPI (`CORDON_BACKEND_OPENAPI`) or a YAML ops file, checked against the manifest at start; backend auth by service key, OAuth client credentials (cached token) or none; tenant and user header names | done | pilot item 2 |
| P20 Provider layer: `IdentityProvider` / `PolicyProvider` / `FlagProvider` behind the engine, chosen by `CORDON_IDENTITY_PROVIDER` (demo, oidc), `CORDON_POLICY_PROVIDER` (demo, webhook with HMAC, opa), `CORDON_FLAG_PROVIDER` (demo, openfeature, http); 150 ms timeouts, fail closed; Render Gate cache 15 s, Action Gate always `bypassCache` | done | demo default unchanged; tested with a local JWKS, OpenFeature in-memory, local webhook / OPA / flag servers |
| P19 Second widget's own action: Issue credit on Account credits (`credits:issue`, up to $1000 by input limit, over $100 needs a finance manager unless one issues it), backend endpoints in the OpenAPI, contract check, engine and e2e tests | done | the manifest drives two widgets with different actions and rules |
| P18 Permit adapter: each permission asked of a Permit.io PDP (`POST /allowed`, tenant per call, fail closed), `FACET_POLICY=permit` | done | OPA, Cerbos and Permit now all plug in |
| P17 Single use in Redis: `@facet/store-redis` wraps any Store (`SET NX EXAT` per capability, kept until it expires), `FACET_CAPABILITIES=redis`; Redis down refuses the action (`capability:unverified`) rather than risk a second run; tested on a real Redis (CI service) with 50 concurrent uses | done | |
| P16 Manifest governance: changes proposed and approved by two people with `cordon:manifest.propose` / `.approve` from the IdP or policy engine (nobody approves their own), stale proposals refused, one-admin rollback to a version that was in force, all in a deployment-wide audit chain that is also where a restarted proxy reads the version in force; `/v1/admin/manifest*` with the admin's own token; console: change requests and versions as two demo operators. The direct `PUT /demo/manifest` is gone | done | |
| P15 Embedded mode: `@facet/embed` (client for render, act and the change feed with reconnect; `<CordonWidget live>`), `apps/support-desk` as a demo company's own app, console tab and e2e | done | the third surface next to the console and MCP |
| P14 Cerbos adapter: each permission asked of a Cerbos PDP (`kind:action`, tenant as scope, fail closed), `FACET_POLICY=cerbos`, example policies in `config/cerbos/` | done | |
| P13 Several proxy instances: a change bus in the engine (`ChangeBus`, local by default), Postgres LISTEN/NOTIFY bus in `@facet/store-postgres` (malformed events dropped, a manifest edited elsewhere loaded from its snapshot after a hash check), `POST /v1/changes` hook for IdP and policy events behind a shared secret | done | tested with two engines on one embedded Postgres |
| P12 Live revocation: a change feed (flags via OpenFeature's configuration-changed event, policy, manifest), `/v1/changes` and `/v1/changes/stream` with the person's token; the MCP widget app watches it and renders again; the console can push changes too (off by default so the stale-button refusal still shows) | done | |
| P11 Durable store: `@facet/store-postgres` (append-only audit table with a trigger, per-tenant advisory lock on the chain, snapshots, used capabilities, approvals compare-and-set), `FACET_STORE=postgres`; tested on embedded Postgres (PGlite), engine end to end | done | the demo itself stays in memory (Reset / Tamper) |
| P10 Live policy engine: OPA adapter (roles and decisions per call, fail closed), `withPolicy(identity, policy)`, `FACET_POLICY=opa`, example Rego | done | a role taken away applies to the next call with a real IdP too |
| P9 Contract check: `pnpm manifest:check` (manifest vs the backend's OpenAPI) in CI, fail closed on new fields (`withheld` for the ones kept inside); the billing API's spec is itself tested against its responses; shown live in the Manifest tab | done | |
| P8 Real IdP: OIDC AuthAdapter (discovery, JWKS with rotation, issuer / audience / expiry / algorithm checks, tenant and roles from named claims, role → permission map, scopes, fixed tenant); `FACET_AUTH=oidc` in the proxy; tested against a local IdP over HTTP | done | docs/connect-your-idp.md |
| P7 Manifest editor: fields × roles matrix, rule decisions and thresholds, YAML, checked as you type; the proxy applies it live (also to capabilities already issued) and logs a `manifest.update` entry with the full text in each tenant's chain | done | now goes through P16 |
| P6 Playwright test of the demo script; README | done | 13 scenarios, run in CI on every push |

## Later (not in the POC)

Everything on the earlier Later list is done. Next candidate: a permanent demo deployment.

## The three wow moments
1. **Live redaction**: switch tenant, role or flag; the same request renders a different, redacted UI.
2. **Live blocks at the Action Gate**: replay, swapped record, raised amount, other tenant's token,
   downgraded role, flag off mid-session, self-approval, velocity → each blocked server-side.
3. **"What they saw"**: every render and action lands in the hash-chained log with the exact payload;
   Verify passes; Tamper edits one entry and Verify shows where the chain breaks.

## Demo script
B2B billing and refunds. Tenants **Northwind** (`refunds_v2` on) and **Globex** (off). Roles
**viewer**, **support**, **finance_manager**. Request: "show invoices for LUMEN-114 and refund $740".
1. Viewer: billing contact masked, card and internal note hidden, no Refund button; forged refund → blocked.
2. Support in Northwind: contact clear; refund $120 → executed; $740 → pending approval; a third refund
   for the same customer within 24 h → approval by the backend's velocity check (delegated rule).
3. Support in Globex: no Refund button (flag off); forged call → blocked.
4. Finance Manager in Northwind: all visible; approves Support's $740.
5. Flip `refunds_v2` off mid-session, click the still-rendered button → blocked.
6. The same widget rendered inside the MCP Apps host; the model sees only `toModel` fields.

## Decisions log
| Date | Decision | Reason |
|---|---|---|
| 2026-12-21 | Pivot to the enforcement proxy; remove contracts, mapper, sync, wrappers, tokens, runtime element, Mantine/ECharts/Carbon UI, Halvard/Wazuh/DefectDojo/Acme demo, tenant tier. | Asaf's direction: no generic generator, no own auth/flags; BYO stack. |
| 2026-12-21 | shadcn/ui only, defaults + aqua; leading libraries only. | Asaf: one good UI library, little customisation. |
| 2026-12-21 | Capability tokens: EdDSA JWT, 90 s, single-use. | jose + Ed25519 already used; Biscuit later. |
| 2026-12-21 | Structured YAML conditions, no eval; `delegate` rules for logic that stays in the backend. | Fail-closed, reviewable; clear boundary with backend logic. |
| 2026-12-21 | Model-blind by default, per-field `toModel` opt-in. | Prompt-injection safety. |
| 2026-12-21 | Full redacted snapshot stored beside the chain, hash in the chain. | "What they saw" evidence; payloads purgeable. |
| 2026-12-21 | Mock billing backend is a separate REST service. | Proves "your existing endpoints". |
| 2026-12-21 | One real adapter: OpenFeature with flagd (in-process, file source). | One adapter covers every major flag vendor; live flips work naturally. |
| 2026-12-21 | Cache on render, fresh on action. | Low latency for streamed UI; downgrades still caught at the click. |
| 2026-12-21 | MCP Apps adapter is a week-1 must-have; manifest check deferred. | Without a real agent surface it reads as "an API gateway with a UI". |
| 2026-12-21 | Stores in memory (behind an interface); Postgres / Redis later. | Demo path first. |
| 2026-12-21 | Product name Cordon; brand tokens, dark default; internal package names stay `@facet/*` for now. | Asaf's brand pack. |
