# Facet threat model

Method: STRIDE per component. Updated at the end of every milestone (CLAUDE.md, Security).
Each mitigation names the milestone that delivers it and its state: **done**, **planned**, or **gap**.

Last updated: M1 (demo vendor API and components), 2026-12-17.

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
| **D**enial of service | Many embeds hammer one upstream | Per-upstream rate limits matching upstream limits, coalescing, short-TTL cache, circuit breaker, backpressure | M3, M1b, M8a | planned |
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

### Vendor component library (`apps/demo-vendor-ui`)
| Threat | Example | Mitigation | Milestone | State |
|---|---|---|---|---|
| **E**levation of privilege | Alert text rendered as markup | Components render text children only; unit test and Playwright test render the hostile fixtures and assert no `img`/`script`/`iframe`, no dialogs, no request to the exfil host | M1 | **done** |
| **T**ampering | Destructive click by mistake | `ActionButton` supports a confirmation step; Facet's own approval policy (M3) is the real control | M1, M3 | partial |
| **I**nformation disclosure | Dev tooling phones home | Storybook telemetry and crash reports disabled in config and on the CLI | M1 | **done** |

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
- Docker images in `docker-compose.yml` are pinned by tag, not digest. Dependabot watches them. Digest pinning lands with the production compose in M8.
- Servers share copy-pasted bootstrap code (headers, health probes). Acceptable for three stubs; extract once the gateway adds real middleware (M3) so headers cannot drift.
- The Halvard mock's default API keys are public demo values. `main.ts` warns at boot when `HALVARD_API_KEYS` is unset; they must never be used outside local demos.
- Rate limiting in the mock is per process (in memory). Fine for a mock; the gateway's own limits (M3) use Redis.
