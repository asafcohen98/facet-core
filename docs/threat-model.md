# Facet threat model

Method: STRIDE per component. Updated at the end of every milestone (CLAUDE.md, Security).
Each mitigation names the milestone that delivers it and its state: **done**, **planned**, or **gap**.

Last updated: M5 (element core, wrappers, elements origin, customer apps), 2026-12-20.

## 1. What we protect

| Asset | Why it matters |
|---|---|
| Upstream API credentials (vendor API keys for Halvard, Wazuh, DefectDojo) | They can isolate hosts, revoke sessions, read every alert. Highest value. |
| Customer security data passing through the gateway | Alerts, hosts, vulnerabilities, user identities (PII). |
| Element sessions (JWTs) | Bearer access to one tenant's elements on one surface. |
| Policies, manifests, mappings | Decide what renders and what actions run. Tampering = privilege escalation. |
| Audit log | Evidence for customers' SOC 2 and incident response. Tampering hides abuse. |
| Signing keys and KMS master key | Compromise breaks sessions, approvals and credential encryption at once. |

## 2. Trust boundaries

```
 Customer browser / AI assistant  ──(B1)──▶  Element origin (iframe / shadow root)
                                               │ postMessage (B2)
 Vendor backend ──(B3: API key → session)──▶  Gateway ──(B4)──▶ Upstream vendor API
 Vendor PM / security lead ──(B5: OIDC)──▶    Studio ──▶ Gateway admin API
 MCP host (Claude Desktop, ...) ──(B6)──▶     MCP server ──▶ Gateway
 Build time only: Mapper ──(B7: schema only)──▶ LLM API
 Gateway / MCP ──(B8)──▶ Postgres, Redis
```

## 3. STRIDE per component

### Gateway (`packages/gateway`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **S**poofing | Forged element JWT | Ed25519 signature checked against the gateway's key (`kid` must match), fixed `alg`, `typ`, issuer and audience; lifetime 5–15 min enforced at issue and at verify. Tests: wrong key, edited claims, `alg: none`, expired, vendor key used as a session → 401 (unit + Playwright) | M3 | **done** |
| **S**poofing | Stolen element JWT replayed | Short lifetime; revocation list in Redis (`POST /v1/sessions/revoke`, vendor-only); per-session rate limits. No per-request `jti` replay check: a session is a bearer credential for its lifetime by design | M3 | **done** (sender-constrained tokens: M8a) |
| **S**poofing | Vendor backend impersonation at session exchange | Vendor key `fct_sk_…` stored as SHA-256 only, looked up by hash; the vendor must own the tenant (404 otherwise); `/v1/sessions*` have no CORS, so no browser can call them | M3 | **done** |
| **T**ampering | Client changes tenant id or element name in a request | Tenant, user, role and elements come only from the verified token. Reads must match a read operation in the spec (literal segments first, parameters `^[A-Za-z0-9._~:@-]{1,200}$`, no `.`/`..`), only declared query parameters are forwarded, element must be granted; unknown body fields are rejected (ajv `removeAdditional: false`) | M3 | **done** |
| **T**ampering | Audit rows edited, removed or reordered in the database | Per-tenant SHA-256 hash chain over canonical JSON; `GET /v1/audit/verify` reports the first broken entry (tested with an edited entry); `audit_entries` is append-only for the app role (trigger + grants, tested on Postgres) | M3 | **done** (head anchoring: open risk) |
| **T**ampering | Approved request swapped for another before it runs | Approval stores a hash of the request; the approver's decision is signed (Ed25519 over id, request hash, approver, time) and re-verified right before the upstream call; a request edited after approval is refused (409) and audited | M3 | **done** |
| **R**epudiation | "I never approved that isolation" | Approver identity and role in the signed record and in the audit chain; no self-approval; role must be a listed approver; every allow / approval / block / deny / refused decision is logged with its rule id | M3 | **done** (SIEM export: M8a) |
| **I**nformation disclosure | Cross-tenant read | Tenant-escape suite: every route must be public (with a written reason) or have a cross-tenant case. 12 gateway cases (sessions, revoke, reads, actions, approvals, audit) prove tenant A cannot see or act on tenant B; Postgres row-level security as a second wall | M0, M1, M3 | **done** |
| **I**nformation disclosure | Upstream credentials in logs or responses | Per-tenant envelope encryption (AES-256-GCM, fresh data key per secret, AAD bound to tenant and upstream, 16-byte tag pinned) behind a `Kms` interface; decrypted per call and never returned; logger redacts `authorization`, `cookie` and token bodies; checked on a live run (logs and `tenant_secrets` hold no key) | M3 | **done** |
| **I**nformation disclosure | Response headers leak, framing, MIME sniffing, caching of sensitive JSON | Baseline headers on every response (CSP `default-src 'none'`, nosniff, DENY, no-store, no-referrer, CORP, HSTS); ZAP baseline in CI | M0 | **done** |
| **I**nformation disclosure | Audit log read by any user of a tenant | `facet.audit` element plus a role in the policy's `audit_readers`; refusals are themselves audited | M3 | **done** |
| **D**enial of service | Many embeds hammer one upstream | Per-upstream sliding-window limiter at 90 % of the registry limit with FIFO queue and backpressure (property test from M1b), per tenant for per-credential budgets and shared otherwise; per-session limits in Redis (reads 300/min, writes 20/min); ETag pass-through. Coalescing, short-TTL cache, circuit breaker and cross-replica upstream budgets in M8a | M1b, M3, M8a | partial |
| **D**enial of service | A hostile or broken upstream stalls or floods the gateway | 10 s timeout, redirects refused, JSON only, body capped at 5 MB while streaming (the stream is cancelled past the cap; tested with an endless body) | M3 | **done** |
| **D**enial of service | Oversized bodies | Fastify `bodyLimit` 1 MiB default on every server; schemas cap every string and array | M0, M3 | **done** |
| **I**nformation disclosure | A viewer sees fields or rows their audience may not (PII to an MSSP partner, tier-0 hosts, a new upstream field nobody classified) | Render policy from the approved manifest decides before any data leaves the gateway: unclassified fields never pass (allowlist projection), `secret` always hidden, masking by classification replaces values server-side, row scopes filter lists and fail closed (missing field = out of scope), out-of-scope records read as 404 and item actions on them are refused. Upstream 4xx bodies become `{error, status}`. ETags carry a hash of the decision so a cached body is never reused under another policy. Tests: PII masked for MSSP partners, tier-0 removed, unclassified `vendor_debug` never returned, prototype keys in upstream JSON cannot pollute | M3b | **done** |
| **I**nformation disclosure | Element rendered somewhere it must not be (people data inside an AI assistant, wrong region, retired element) | Surface (`web`/`iframe`/`mcp`) comes from the signed session; residency and plan from the tenant record (server side, cached 30 s); deny returns a reason and the "not available" state, never data, and logs `render`/`read` deny with the rule. Test: `halvard.users` on an `mcp` session refuses to render and read | M3b | **done** |
| **I**nformation disclosure | Bulk exfiltration through export | Export is a gateway endpoint, denied unless a manifest rule allows it, shaped like reads, capped at 5,000 rows, audited with row counts; CSV cells that start with `= + - @` are quoted against formula injection. Copy restriction is a deterrent only (what a viewer sees, they can copy) | M3b | **done** |
| **D**enial of service | One audience reads an element in bulk | Per-element read rates from the manifest (`readsPerMinute`) on top of per-session limits; row caps clamp the spec's limit parameter and drop paging parameters | M3b | **done** |
| **E**levation of privilege | Action run outside its allowed hours, or by a plan that does not include it | Action rules in the manifest: plan audience, requesters and time window, checked on request and the window re-checked when an approver approves (outside it the request stays pending, 403, audited). Tests: revoke sessions on Sunday and at 22:30 London denied; Standard plan cannot contain hosts | M3b | **done** |
| **T**ampering | A manifest that drifted from the spec silently changes what a button does | The gateway refuses to boot on a manifest whose actions are missing from the spec or whose labels changed, or whose row scope filters on a field the list does not return; drafts are never served; approved manifests need an approver, a date and no "needs review" items (schema) | M3b | **done** (re-sync flow: M4b) |
| **E**levation of privilege | Destructive action without approval | Deny by default; destructive verbs default to `approval`; unlisted writes `block`; requester roles per action; buttons show the gateway's decision (`GET /v1/actions`) and the gateway re-decides on every call. Playwright: analyst's isolate waits for the SOC lead; analyst's revoke is blocked in the UI and at the API | M3 | **done** |

### Element runtime and wrappers (`packages/runtime`, `packages/wrappers`, `packages/ui`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **S**poofing | Another window posts fake session or reload messages to an element iframe, or fake events to the page | Both sides check `event.origin` **and** `event.source` (the iframe's own window / `window.parent`) on every message and parse messages strictly; the frame accepts only parents on its allowlist (also enforced by CSP `frame-ancestors`) and only sessions that name an allowed gateway; the page refuses a frame served from its own origin. Semgrep rules `facet-postmessage-wildcard-origin`, `facet-message-listener-needs-origin-check` | M0 (rules), M5 | **done** |
| **T**ampering | Host page CSS or script reaches into the element | Shadow root for every element (vendor CSS scoped to `:host`, Mantine variables and portals inside); sandboxed iframe (`allow-scripts allow-same-origin` on a separate origin, no top navigation, popups or forms) for full isolation. An open shadow root is not a boundary against page script: the iframe is | M5 | **done** (shadow root is isolation of styles, not of script) |
| **R**epudiation | "I never asked to contain that host" | Every action goes through the gateway (audited with the session's user); the element core sends only `POST /v1/actions` with the spec's operation | M3, M5 | **done** |
| **I**nformation disclosure | Element session readable by customer code | Accepted: the embedding page can read the element session in every mode (it fetched it from its own backend). The session is scoped to tenant, user, element list and surface, lives 5–15 min and is revocable; upstream credentials never reach the browser. Elements report only outcomes to the page (`ready`, `action` outcome), never data | M3, M5 | **done** (accepted, see decisions) |
| **I**nformation disclosure | Data read by an element leaks into the page DOM | Rendered inside the shadow root or the iframe; events carry no record data | M5 | **done** |
| **D**enial of service | An embed hammers the gateway | Session caching (renew 60 s before expiry, one request in flight), per-session read rates in the gateway | M3, M5 | **done** |
| **E**levation of privilege | XSS via API text (e.g. an alert description with HTML or prompt injection) | Text rendered as text (unit test with a hostile hostname); ESLint + Semgrep ban HTML sinks; elements origin CSP `default-src 'none'`, `script-src 'self'`, `require-trusted-types-for 'script'`, `trusted-types 'none'` (e2e: zero violations) | M0 (lint/SAST), M5 (CSP, TT) | **done** |
| **E**levation of privilege | A component's button says one thing and does another | The element core's confirmation shows the spec's label for the call it sends, with the manifest's side effects | M5 | **done** |

### MCP server (`packages/mcp-server`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **S**poofing | Unauthenticated MCP client calls tools | Bearer token required on `/mcp` (401 otherwise), compared as SHA-256 digests in constant time; stdio serves the one person named by `FACET_MCP_TOKEN`; element sessions minted server-side for that person, tenant and the `mcp` surface | M6 | done (dev tokens; OAuth 2.1 open) |
| **S**poofing | A web page drives the HTTP endpoint from a browser (DNS rebinding, CSRF) | `Origin` allowlist (403 otherwise), CORS only for allowed origins, bind to 127.0.0.1 in dev | M6 | done |
| **T**ampering / **E**oP | Prompt injection in API data makes the assistant trigger actions | Model results carry only the decision and filters, never record text; no tool performs an action (actions only from element buttons, after confirmation); descriptions come from approved manifests only; writes go through gateway policy (approval for destructive verbs) | M6, M3b | done (unit test: no record text in tool results) |
| **E**oP | The app (or a compromised bundle) calls arbitrary gateway routes through the proxy tool | `facet_gateway` is app-only (hidden from the model) and forwards only an allowlist (element decision/mapping, upstream reads, `POST /v1/actions`, approvals); dot segments and encoded slashes refused; the gateway still applies the session's policy | M6 | done |
| **I**nformation disclosure | Element session token or records leak from the chat iframe | The iframe holds a placeholder session; CSP `connect-src 'none'` via `connectDomains: []`; records reach the UI only, not model context | M6 | done |
| **I**nformation disclosure | Element restricted from AI assistants rendered anyway | Not offered as a tool (manifest `render.surfaces`), and the gateway denies render for `mcp` sessions | M3b, M6 | done |
| **T**ampering | Cross-tenant reads through `/mcp` | Identity (tenant) comes from the token, never from arguments; tenant-escape cases for `POST/GET/DELETE /mcp` | M6 | done |
| **R**epudiation | Actions from the assistant are indistinguishable from other surfaces | Audit entries for actions carry `details.surface: "mcp"` and the person's id | M6 | done |

### Studio (`apps/studio`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **S**poofing | Account takeover of a vendor PM | OIDC sign-in, no local passwords | M7b | planned |
| **T**ampering | CSRF on policy changes | SameSite cookies + CSRF token; abuse test | M7b, M8a | planned |
| **R**epudiation | Who changed exposure rules | Every policy change audited with actor and diff | M7b | planned |
| **E**oP | PM role grants itself approver rights | Role separation: PM, developer, approver | M7b | planned |

### Mapper and sync (`packages/mapper`, `packages/sync`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **I**nformation disclosure | Customer data sent to the LLM | The mapper has no input for data: it reads the parsed spec and `contracts.json` only. `schemaOnly()` copies an allowlist of keys (path, type, format, enum, required, description), so spec `examples` and `default` values never cross. The model runs only at build time (`mapping:generate --model`), only for low-confidence or unbound targets, never in the runtime or gateway (the runtime depends on the mapping's zod schema, not on `@facet/mapper`). Tests: every value in the seeded Halvard data (3,461 distinct values: hostnames, IPs, emails, ids, alert text, the prompt-injection alert included) is absent from every request; a canary in `examples`/`default` never reaches the request; requests carry only allowlisted field keys | M4 | **done** |
| **T**ampering | Model suggests a binding that maps a label to the wrong action, or invents a field | Labels come from the spec (principle 4). The answer is structured output validated by zod, then re-checked: open targets only, existing fields only, compatible types only, enum maps must cover every source value with real target values, item actions only. Model confidence is capped at 0.9 and every binding below 0.6 is flagged for human review. Tests for each rejection | M4 | **done** (human review UI: M7) |
| **T**ampering / **E**oP | Prompt injection in vendor spec descriptions steers the model | Descriptions are the vendor's own documentation (its spec), sent inside a delimited block with an instruction to treat them as data; whatever the model answers can only pick among existing fields and actions (validation above) and is reviewed by a person before approval | M4 | **done** (bounded) |
| **I**nformation disclosure | A binding routes a secret field into a visible prop | Fields the parser flags `sensitive` (writeOnly, `format: password`, secret-like names) are never candidates, in stage 1 or stage 2. The gateway's manifest projection still decides what data leaves (M3b) | M4 | **done** |
| **T**ampering | A crafted mapping.json reads prototype keys or injects markup | The runtime parses mapping.json with a strict zod schema (paths are plain dotted identifiers), reads own properties only, passes scalars only (objects become empty), and unknown enum values render empty instead of guessed. Components render text as text | M4 | **done** |
| **T**ampering | Malicious spec change upstream silently widens exposure | Sync never widens exposure: a new field is never bound and never classified automatically, so the gateway's manifest projection keeps it out of every response until a person classifies it (a `classify` review item; tested end to end: `site` stays hidden). A rename carries the old field's classification (same data, same meaning, detected at similarity ≥ 0.6 on type, format, description and enum values); anything else touching a bound field (removed field, type change, enum values, removed prop, removed action) opens a review item and the element keeps its version. Sync validates every manifest and the mapping before writing anything | M4b | **done** (approval UI: M7) |
| **T**ampering | A rename is misdetected and data lands in the wrong prop | Renames need the same type and format plus description/enum/name similarity ≥ 0.6; below that a change is a removal plus an addition (a review item). A carried binding is re-checked for type compatibility and keeps at most the rename's confidence; under 0.6 it opens a review. The changelog records every rename, so a person can see and undo it | M4b | **done** |
| **S**poofing / **I**nformation disclosure | An embed pins a version to read a field the current version no longer allows | The pin header only selects the shape: the render decision and field projection always come from the current manifest, and translation runs after projection, so a pin can rename visible fields back but never reveals a hidden one. Versions the element never had are refused (`404 version_unavailable`); the ETag includes the pin so a cached response never crosses shapes. Tested: pinned reads, unknown versions, tenant-escape on the mapping route | M4b | **done** |

### Upstream: Halvard mock (`apps/demo-vendor-api`)
Not part of Facet, but it stands in for every real upstream, so it behaves like a well-built vendor API
and the gateway is tested against those behaviours.

| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **S**poofing | Request without or with a guessed API key | Bearer key per org, compared in constant time per key; 401 with `WWW-Authenticate` | M1 | **done** |
| **I**nformation disclosure | One customer org reads another's hosts, alerts, users | Org id comes only from the key; every store call takes it first; 12 routes × cross-org cases in the tenant-escape suite (lists, filters by B-only names, detail by id, actions) | M1 | **done** |
| **I**nformation disclosure | Existence oracle: 409 on another org's isolated host | Cross-org ids always 404, tested with B records in the state where the action would succeed | M1 | **done** |
| **I**nformation disclosure | API keys in logs | Logger redacts `authorization` and `cookie` | M1 | **done** |
| **I**nformation disclosure | Shared caches store org data | `Cache-Control: private, no-cache` on org data; ETags differ per org | M1 | **done** |
| **T**ampering | Caller mutates records it was handed | Store returns copies on every read; test proves it | M1 | **done** |
| **T**ampering | Unknown fields or bad ids reach handlers | Schema validation on params, query and body; responses serialised to the schema (extra fields dropped) | M1 | **done** |
| **D**enial of service | One org exhausts the API | 600 req/min per key, `429` + `Retry-After`; 1 MiB body limit | M1 | **done** |
| **E**levation of privilege | Hostile text in alerts (HTML, prompt injection) | Returned only as JSON strings; fixtures `alr_inject01` and `alr_hostile01` exist so every downstream surface can prove it renders them inert | M1 (fixtures), M5, M6, M8a | **done** (fixtures; M5 e2e: both render as plain text in the customer apps) |

### Upstreams: real open-source tools (`apps/real-targets`)
Local, optional (`real` profile). They hold no real data, but they model what Facet faces in production.

| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **S**poofing | Default credentials shipped by the upstream's own compose (DefectDojo's fixed `DD_SECRET_KEY`, AES key, DB password) | One-shot init containers generate every secret per install into a volume; services read them via `*_FILE`; nothing committed; admin password never printed | M1b | **done** |
| **S**poofing | Facet talks to a fake Wazuh API (MITM on the HTTPS hop) | Wazuh API certificate from a per-install CA; clients pin that CA (`WAZUH_CA_FILE`); verification never disabled | M1b (setup), M3 (gateway client) | partial |
| **S**poofing | A leaked agent enrollment token enrolls a rogue agent | Seed mints tokens with a 15 min lifetime and exactly as many uses as agents; passed in one command's environment only, never written to disk | M1b | **done** |
| **I**nformation disclosure | Recordings committed to the repo contain a token or password | Recorder refuses to write a file containing the session token or either password; CI test scans recordings for JWTs, 40-hex tokens and secret-named keys; data is the fictional seed | M1b | **done** |
| **I**nformation disclosure | Upstream ports reachable from the network | All published ports bind `127.0.0.1`; agents and DefectDojo internals have no published ports | M1b | **done** |
| **I**nformation disclosure | Pulling images reports the operator's IP to a vendor registry | DefectDojo images pulled from Docker Hub instead of its default logged registry | M1b | **done** |
| **E**levation of privilege | Hostile scanner text (HTML, prompt injection) arrives through a real tool | Two hostile findings seeded through DefectDojo's real import path and kept in recordings, for M2/M5/M6 render tests | M1b (fixtures) | **done** (fixtures) |
| **T**ampering | Upstream treats errors as success (Wazuh: missing agent = `200` with `failed_items`) and Facet reports a failed action as done | Recorded error shapes; the mapper and gateway must read the envelope, not only the status | M2, M3 | planned |
| **T**ampering | Third-party images change under the same tag | Tags pinned to exact versions; DefectDojo's Postgres and Valkey pinned by digest; Wazuh and DefectDojo app images by tag only | M1b, M8 | partial |


| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **E**levation of privilege | Alert text rendered as markup | Components render text children only; unit test and Playwright test render the hostile fixtures and assert no `img`/`script`/`iframe`, no dialogs, no request to the exfil host | M1 | **done** |
| **T**ampering | Destructive click by mistake | `ActionButton` supports a confirmation step; Facet's own approval policy (M3) is the real control | M1, M3 | partial |
| **I**nformation disclosure | Dev tooling phones home | Storybook telemetry and crash reports disabled in config and on the CLI | M1 | **done** |

### Neutral elements and the M2 gallery (packages/spec-parser, tokens, ui; Studio `/gallery`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **E**levation of privilege | API text rendered as markup in a table, card or chart | Every value is a React text node; ESLint bans HTML sinks; ECharts tooltips use `renderMode: 'richText'` (no HTML formatter); unit tests render Halvard's `alr_hostile01` and DefectDojo's hostile finding (recorded from the real tool) and assert no `img`/`script`/`on*`; Playwright asserts no dialog and no request leaves the origin | M2 | **done** |
| **T**ampering | A button says one thing and calls another | Labels come from the operation that the button calls (`data-operation`); duplicate labels on one element are made unique from the spec itself (PUT → "Replace", else the path segment, else the method); tested on all four specs | M2 | **done** |
| **E**levation of privilege | A write runs without a policy | Inferred policy is deny by default: destructive verbs → `approval`, every other write → `block` with its reason. From M3 the gateway decides and enforces; the UI only shows its decision | M2, M3 | **done** |
| **I**nformation disclosure | The Halvard API key reaches the browser | From M3 the gallery holds only an element session minted server-side by a dev "vendor backend"; Playwright asserts the only `authorization` header the page sends is a session JWT, the page never contacts the Halvard API, and no `hv_demo_` or `fct_sk_` value is in the DOM. The M2 proxy is gone | M2, M3 | **done** |
| **I**nformation disclosure | Secret-looking fields shown | Fields that are `writeOnly`, `format: password`, or named like secrets (`password`, `token`, `secret`, `api_key`, `private_key`, `credential`) are flagged `sensitive` by the parser and masked by every component; classification from the manifest replaces this heuristic in M3b | M2, M3b | partial |
| **T**ampering | CSS injection through a vendor's token file | Tokens are parsed and validated: colours must be hex, sizes in range, font names from a safe character set (`x; } body {…}` is rejected); only generated CSS variables reach the page | M2 | **done** |
| **I**nformation disclosure | Object paths from a spec read inherited properties (`__proto__`, `constructor`) | `getPath` reads own properties only (unit test) | M2 | **done** |
| **D**enial of service | 100k-row lists freeze the page | Tables are virtualised (TanStack Virtual); the gallery reads at most 5 pages per resource and says when it truncated | M2 | **done** |

### Data stores (Postgres, Redis)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **I**nformation disclosure | Stores reachable from the network | Compose binds ports to `127.0.0.1` only; Redis requires a password; `no-new-privileges` | M0 | **done** |
| **I**nformation disclosure | Query forgets tenant filter | RLS enabled and forced on every tenant-owned table, keyed on `current_tenant()` set per transaction; the gateway serves requests as `facet_app` (no superuser, no BYPASSRLS), because superusers skip RLS even when forced. Live tests: a query with no tenant or another tenant set sees nothing (a one-off run with the superuser pool swapped in failed 5 of them, so the tests do guard RLS) | M0, M3 | **done** |
| **T**ampering | App role rewrites history | `facet_app` has no UPDATE or DELETE on `audit_entries`, and a trigger refuses both for everyone; tested on Postgres | M3 | **done** |
| **T**ampering | Default passwords used outside local dev | Local-only defaults; `.env.example` documents overrides; production deploy (M8) requires secrets | M8 | gap until M8 |
| **I**nformation disclosure | Data residency violated | `tenants.data_residency` tag in schema from M0; enforced by policy in M3b | M0, M3b | partial |

### Supply chain and CI
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **T**ampering | Compromised dependency or typosquat | Frozen lockfile; lockfile policy (registry only, no git/tarball deps); `minimumReleaseAge` 24 h; install scripts only for allowlisted packages (`onlyBuiltDependencies`) | M0 | **done** |
| **T**ampering | Known-vulnerable dependency | `pnpm audit --audit-level high`, OSV scan, dependency review on PRs, Dependabot | M0 | **done** |
| **T**ampering | Compromised GitHub Action | Actions pinned to commit SHAs; `contents: read` token; `persist-credentials: false` | M0 | **done** |
| **I**nformation disclosure | Secret committed | gitleaks over full history on every push | M0 | **done** |
| **T**ampering | Insecure code pattern merged | Semgrep (`p/typescript`, `p/nodejs`, `p/secrets` + Facet rules with their own tests) | M0 | **done** |
| **T**ampering | Unknown components shipped | CycloneDX SBOM per build, kept 90 days | M0 | **done** |
| **T**ampering | Tampered container image | Non-root distroless images signed with cosign | M8 | planned |

## 4. Open risks
- MCP identity uses static bearer tokens (development tokens plus `FACET_MCP_USERS`). Production needs the MCP authorization spec (OAuth 2.1 with the vendor's IdP) so a person's tokens expire and can be revoked; until then a leaked token works until it is removed from configuration.
- The MCP server renders inside hosts Facet does not control. Facet sets the resource CSP and keeps secrets server-side, but the host decides how the iframe is sandboxed; M6 verified a reference host built to the MCP Apps spec, not Claude Desktop itself.
- Wazuh counts its 300 requests per minute per client address. The upstream limiter is still per gateway process: two replicas behind one NAT could each spend the full budget. Redis-shared upstream budgets move to M8a.
- DefectDojo publishes no API limit. Facet's 500 per minute comes from one measurement on a 4 vCPU host; a slower vendor deployment needs its own measurement (per-deployment setting, still open).
- Docker images in `docker-compose.yml` are pinned by tag, not digest. Dependabot watches them. Digest pinning lands with the production compose in M8.
- Servers share copy-pasted bootstrap code (headers, health probes). The MCP server now has real routes too; extract a shared module in M8.
- The Halvard mock's default API keys are public demo values. `main.ts` warns at boot when `HALVARD_API_KEYS` is unset; they must never be used outside local demos.
- Rate limiting in the mock is per process (in memory). Fine for a mock; the gateway's per-session limits use Redis.
- Field classification drafts are inferred from names, formats and descriptions and every inference is marked "needs review"; the gateway only serves approved manifests, so a wrong guess can reach a viewer only if a PM approves it unread. M7b's review screen must make each inference visible.
- Copy restriction (`copy` rules) is a UI deterrent (`user-select: none`, copy event blocked), not a control. Export is the enforceable path. Documented as such in the gateway README.
- Read rates from manifests are counted per session (in Redis) and row caps per request, so one person with several sessions can read more in total. Per-tenant, per-element budgets arrive with M8a.
- The viewer's plan and residency are cached for 30 s per gateway process: a downgrade takes up to 30 s to apply.
- Row scopes on detail-only fields are refused at boot instead of being supported (the gateway would need a detail read per row). A vendor that needs one must expose the field in its list.
- The Studio's dev "vendor backend" (`apps/studio/vendor-backend.ts`) holds the demo vendor key in the Vite process. Development only; a real vendor runs this exchange on its own server.
- Audit chain head is not anchored outside the database. Someone with database admin rights could rewrite a whole tenant chain and recompute every hash. Plan: sign each head with the gateway key and ship heads to the SIEM export (M8a).
- Every proxied read and every render is an audited decision, so audit volume grows with page views (about 10 to 15 entries per gallery load since M3b). Fine for the POC; M8a needs sampling or batching for reads and a retention policy.
- The mapper's evaluation set is small (4 resource→component pairs, 27 labelled bindings), and the stage-1 vocabulary (a short synonym list) was written while looking at the Halvard labels; the held-out Wazuh pair was labelled before tuning, but its field list had been seen. 100% on this set does not predict 100% elsewhere. Every binding is still reviewed by a person before approval (M7), and M4b re-runs the mapper on changes.
- Sync (M4b) runs as a CLI (`pnpm sync`) on files; the scheduler and webhook that run it, and fetching the spec URL and the component package by git ref or npm version, arrive with the Studio (M7). The compatibility layer translates renames only: a removed field cannot be served to an older pin, so it opens a review instead. Exports (CSV) use the current field names even for a pinned embed.
- Stage 2 (the model) has not been measured: this environment has no model credentials. CI runs stage 1 and its ablations; `FACET_EVAL_MODEL=1 pnpm mapping:eval` measures stage 2 where credentials exist.
- Wazuh (`jwt-login`) credentials are not supported by the gateway yet: calls fail closed with `unsupported_auth`. Login exchange and token caching arrive with the first Wazuh element.
- The approval signature is made by the gateway's key on the approver's behalf, not by the approver's own key. It proves the gateway saw that approver decide; approver-held keys (WebAuthn) are a later option.
- Wrappers and `mount.js` run element code in the customer's page, so the page (and any script it loads) can read what the element renders and its element session. The sandboxed iframe on the elements origin is the delivery for customers that need the element's data out of reach of their own page scripts; even then the page holds the session it handed over.
- The elements origin runs as a Vite dev server in the POC (CSP and Trusted Types enforced by the browser, but dev tooling serves modules). A built, static, hashed bundle served with the same headers comes with M8; subresource integrity for `mount.js` comes with it.
- Element lists show the first page (100 rows); a customer cannot page further inside the element yet (M7 element settings).
- Development keys live in `.facet/` (mode 0600, gitignored). A local gitleaks `dir` scan flags the signing key there; CI scans git history, which never contains it.
