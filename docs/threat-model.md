# Facet threat model

Method: STRIDE per component. Updated at the end of every milestone (CLAUDE.md, Security).
Each mitigation names the milestone that delivers it and its state: **done**, **planned**, or **gap**.

Last updated: M1b (real upstreams: Wazuh, DefectDojo), 2026-12-17.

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
| **S**poofing | Forged or replayed element JWT | Short-lived (5–15 min) signed JWT bound to tenant, audience, element list, surface; revocation list in Redis; `jti` replay check | M3, M8a | planned |
| **S**poofing | Vendor backend impersonation at session exchange | API key per vendor tenant, hashed at rest, constant-time compare | M3 | planned |
| **T**ampering | Client changes tenant id or element name in a request | Tenant id read only from the verified token, never from the request; every query scoped server-side | M3 | planned |
| **T**ampering | Policy or audit rows edited in the database | Hash-chained audit with verify endpoint; policy versions signed and audited | M3, M3b | planned |
| **R**epudiation | "I never approved that isolation" | Approvals signed by the approver identity; every allow/mask/deny/approve logged with rule id; chain export to SIEM | M3, M3b | planned |
| **I**nformation disclosure | Cross-tenant read | Tenant-escape suite: every route must be public (with a written reason) or have a cross-tenant case; every non-public route must refuse unauthenticated calls. Enforced in CI | M0 (guard), M1 (upstream cases), M3+ (gateway cases) | **done** (guard), planned (gateway) |
| **I**nformation disclosure | Upstream credentials in logs or responses | Envelope encryption per tenant behind KMS interface; redaction in logger; never serialised to clients | M3 | planned |
| **I**nformation disclosure | Response headers leak, framing, MIME sniffing, caching of sensitive JSON | Baseline headers on every response (CSP `default-src 'none'`, nosniff, DENY, no-store, no-referrer, CORP, HSTS); ZAP baseline in CI | M0 | **done** |
| **D**enial of service | Many embeds hammer one upstream | Per-upstream limits from a registry that records each number's source (published or measured); sliding-window limiter at 90 % of the limit with a FIFO queue and backpressure (property test: 1,000 embeds × 10 requests never exceed the limit; against real Wazuh 400 requests got 101 × 429 without it and 0 with it). Coalescing, short-TTL cache, circuit breaker and Redis-shared limiter state in M3/M8a | M1b (limiter), M3, M8a | **done** (limiter), planned (rest) |
| **D**enial of service | An upstream that counts by client IP (Wazuh) is exhausted by one noisy tenant, starving the others behind the same gateway address | Registry scope `per-client-ip` marks the budget as shared; per-tenant fair share inside that budget | M1b (model), M3 (fair share) | partial |
| **D**enial of service | Oversized bodies | Fastify `bodyLimit` 1 MiB default on every server | M0 | **done** |
| **E**levation of privilege | Destructive action without approval | Deny by default; destructive verbs default to `approval`; labels and calls derived from one operation definition | M3 | planned |

### Element runtime and wrappers (`packages/runtime`, `packages/wrappers`, `packages/ui`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **S**poofing | Host page posts fake messages to the element iframe | `postMessage` with explicit target origin; listeners check `event.origin` (Semgrep rules `facet-postmessage-wildcard-origin`, `facet-message-listener-needs-origin-check`) | M0 (rules), M5 | **done** (rules) |
| **T**ampering | Host page script reaches into element DOM | Separate origin, sandboxed iframe, shadow root for neutral elements | M5 | planned |
| **I**nformation disclosure | Element token readable by customer code | Token held inside the element origin only; never exposed to wrappers' public API | M5 | planned |
| **E**levation of privilege | XSS via API text (e.g. an alert description with HTML or prompt injection) | Text rendered as text; ESLint `no-restricted-syntax` + Semgrep `facet-no-html-sink` ban `innerHTML`, `dangerouslySetInnerHTML`, `insertAdjacentHTML`, `document.write`; strict CSP + Trusted Types on element origin | M0 (lint/SAST), M5 (CSP, TT) | **done** (lint/SAST) |

### MCP server (`packages/mcp-server`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **S**poofing | Unauthenticated MCP client calls tools | Session flow through gateway; surface claim `ai-assistant` in token | M6 | planned |
| **T**ampering / **E**oP | Prompt injection in API data makes the assistant trigger actions | API data never placed into tool descriptions; writes always via gateway policy (approval for destructive verbs); manifest-derived descriptions only | M6, M3b | planned |
| **I**nformation disclosure | Element restricted from AI assistants rendered anyway | Surface restriction evaluated in the gateway on render | M3b | planned |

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
| **I**nformation disclosure | Customer data sent to the LLM | Schema-only input; test that fails if any response data reaches the model client | M4 | planned |
| **T**ampering | Model suggests a binding that maps a label to the wrong action | Labels come from the spec (principle 4); LLM output strict-JSON + zod; human approval below threshold | M4 | planned |
| **T**ampering | Malicious spec change upstream silently widens exposure | Breaking or low-confidence changes open a review item; old version keeps serving | M4b | planned |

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
| **E**levation of privilege | Hostile text in alerts (HTML, prompt injection) | Returned only as JSON strings; fixtures `alr_inject01` and `alr_hostile01` exist so every downstream surface can prove it renders them inert | M1 (fixtures), M5, M6, M8a | **done** (fixtures) |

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
| **E**levation of privilege | A write runs without a policy | Inferred policy is deny by default: destructive verbs → `approval`, every other write → `block` with its reason. Approval opens a request and never runs; destructive actions confirm even when allowed. M2 sends no writes at all | M2, M3 | partial (enforcement moves to the gateway in M3) |
| **I**nformation disclosure | The Halvard API key reaches the browser | The M2 preview reads through a Vite dev-server proxy that adds the key server-side, strips cookies and refuses non-GET (405). Playwright asserts no `authorization` header from the page and no key in the DOM. Replaced by gateway sessions in M3 | M2 → M3 | **done** for M2 |
| **I**nformation disclosure | Secret-looking fields shown | Fields that are `writeOnly`, `format: password`, or named like secrets (`password`, `token`, `secret`, `api_key`, `private_key`, `credential`) are flagged `sensitive` by the parser and masked by every component; classification from the manifest replaces this heuristic in M3b | M2, M3b | partial |
| **T**ampering | CSS injection through a vendor's token file | Tokens are parsed and validated: colours must be hex, sizes in range, font names from a safe character set (`x; } body {…}` is rejected); only generated CSS variables reach the page | M2 | **done** |
| **I**nformation disclosure | Object paths from a spec read inherited properties (`__proto__`, `constructor`) | `getPath` reads own properties only (unit test) | M2 | **done** |
| **D**enial of service | 100k-row lists freeze the page | Tables are virtualised (TanStack Virtual); the gallery reads at most 5 pages per resource and says when it truncated | M2 | **done** |

### Data stores (Postgres, Redis)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **I**nformation disclosure | Stores reachable from the network | Compose binds ports to `127.0.0.1` only; Redis requires a password; `no-new-privileges` | M0 | **done** |
| **I**nformation disclosure | Query forgets tenant filter | `current_tenant()` predicate for row-level security from the first schema; RLS policies on every tenant-owned table | M0 (function), M3 (policies) | partial |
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
- Wazuh counts its 300 requests per minute per client address. Until the limiter state is shared in Redis (M3), two gateway replicas behind one NAT could each spend the full budget.
- DefectDojo publishes no API limit. Facet's 500 per minute comes from one measurement on a 4 vCPU host; a slower vendor deployment needs its own measurement (per-deployment setting in M3).
- Docker images in `docker-compose.yml` are pinned by tag, not digest. Dependabot watches them. Digest pinning lands with the production compose in M8.
- Servers share copy-pasted bootstrap code (headers, health probes). Acceptable for three stubs; extract once the gateway adds real middleware (M3) so headers cannot drift.
- The Halvard mock's default API keys are public demo values. `main.ts` warns at boot when `HALVARD_API_KEYS` is unset; they must never be used outside local demos.
- Rate limiting in the mock is per process (in memory). Fine for a mock; the gateway's own limits (M3) use Redis.
- Sensitive-field detection in M2 is a name heuristic. A field it misses is shown in clear until the manifest's field classification (M3b) is in place.
- The M2 dev proxy holds a demo API key in the Vite process. It is a development convenience for the gallery only, read-only, and goes away when the gateway lands (M3).
