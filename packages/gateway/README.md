# @facet/gateway

The only place where an element session turns into an upstream call. Issues short-lived element sessions, proxies
reads, decides what every element may show each viewer (render policy) and shapes the data to match, checks every
write against policy, runs approvals, and keeps a hash-chained audit log per tenant.

Dev port: 4000 (`GATEWAY_PORT`). Health: `GET /healthz`; readiness (Postgres and Redis reachable): `GET /readyz`.

```
pnpm db:up          # Postgres and Redis (docker compose)
pnpm dev            # gateway on :4000; migrates, enables the app role, seeds the fictional demo vendor
```

## Who calls what

| Caller | Credential | Endpoints |
|---|---|---|
| Vendor backend (server to server) | Facet vendor key `fct_sk_…` (stored as SHA-256) | `POST /v1/sessions`, `POST /v1/sessions/revoke` (never callable from a browser: no CORS) |
| Element in the browser, iframe or MCP host | Element session JWT (Ed25519, 5–15 min) | everything else under `/v1` |
| Anyone | none | `/healthz`, `/readyz`, `/.well-known/jwks.json` |

The session is bound to one vendor, one tenant, one user and role, a list of element names (`halvard.hosts`,
`facet.approvals`, `facet.audit`, …) and a surface (`web`, `iframe`, `mcp`). The tenant always comes from the verified
token, never from the request. Revoked sessions are kept in Redis until they would have expired.

## Endpoints

| Endpoint | What it does |
|---|---|
| `POST /v1/sessions` | `{tenantId, user: {id, role}, elements, surface?, ttlSeconds?}` → `{token, sessionId, expiresAt}`. The vendor must own the tenant. |
| `POST /v1/sessions/revoke` | `{token}` → 204. Only the vendor that issued it. |
| `GET /v1/session` | The caller's session (user, role, elements, surface, expiry). |
| `GET /v1/elements/:element` | The render decision for this viewer: `allow`, `mask` or `deny` (with the manifest's reason), the rule, each field's treatment (`clear`, `masked`, `hidden`), row cap, export and copy, and the approved business context (`explain`) unless denied. Audited as `render`. |
| `GET /v1/upstreams/:upstream/*` | Read proxy. The path must match a read operation in the upstream's spec, its element must be in the session and render for this viewer, and only the query parameters the spec declares are forwarded. The response is shaped by the render decision (see below). ETags carry a hash of the decision. Upstream 4xx bodies become `{error, status}`. |
| `GET /v1/export/:upstream/*` | CSV of a list, shaped like a read, following the upstream's cursor up to 5,000 rows. Denied unless the manifest has an export rule for this viewer. Audited as `export`. |
| `GET /v1/actions` | Each action's decision for this session (`allow`, `approval`, `block`) with its reason and rule, so buttons show the truth. |
| `POST /v1/actions` | `{upstream, operationId, params, body?}`. `block` → 403; `approval` → 202 with a pending request; `allow` → runs and returns the upstream result. |
| `GET /v1/approvals[?status=]`, `GET /v1/approvals/:id` | The tenant's approval requests and whether this user may decide. |
| `POST /v1/approvals/:id/approve` / `reject` | `{note?}`. Approve signs the request (Ed25519 over id, request hash, approver, time), re-reads and verifies it, then makes the upstream call. No self-approval; expired requests cannot be decided. |
| `GET /v1/audit?after=&limit=`, `GET /v1/audit/verify` | The tenant's audit log and the chain verdict. Only the roles in the policy's `audit_readers`. |

Every decision (allow, mask, approval, block, deny, refused approval) is written to the audit log with the rule
that made it, e.g. `manifest:halvard.hosts@1.0.0#partners-no-pii`, `default:destructive-verb:isolate`,
`session:element-not-granted`. Reads also record every rule that applied, which fields were masked or hidden and how
many rows were removed or capped.

## Policy

Two sources, both validated strictly at boot (a mismatch with the spec stops the gateway):

- **Element manifests**, `config/manifests/<upstream>/<resource>.json`: one per element, approved by the vendor PM
  (schema and draft generator in `@facet/runtime`). They hold the business context, the field classification, the
  render policy and each action's rule. Drafts in `drafts/` are never served. An element without an approved
  manifest does not render and its actions do not run.
- **Upstream defaults**, `config/policies/<upstream>.yaml`: approvers, approval lifetime and audit readers. Action
  rules no longer live here (an `actions:` key is an error).

```yaml
version: 1
upstream: halvard
defaults: { approvers: [soc-lead], approval_ttl_seconds: 86400, audit_readers: [soc-lead, auditor] }
```

Roles and plans are the vendor's own: the vendor backend puts the role in the session; the plan (`tier`) and data
residency come from the tenant record.

### On render (every element view and every read)

In order; the first deny wins and nothing is read:
1. approved manifest present, element not retired;
2. **audience** (plans, roles, accounts);
3. **surface** (`web`, `iframe`, `mcp`) from the signed session;
4. **data residency** of the tenant;
5. **time windows** for an audience.

Then the data is shaped:
- **fields**: only classified fields leave the gateway; `secret` is always hidden; **masks** by classification
  replace values (`••••••`) or hide them;
- **row scopes** keep only matching records. They fail closed (a record without the field is out of scope);
  out-of-scope details read as 404 and item actions on them are refused;
- **volume**: `maxRows` clamps the spec's limit parameter (one page, no paging past it) and `readsPerMinute` limits
  reads per session and element;
- **export** needs an explicit rule (default `default:export-denied`).

**Copy** rules only switch off text selection in the element. That is a deterrent: anything a viewer can see, they
can copy.

### On action

Element granted → render not denied → the manifest's action rule (or the spec default: destructive verbs need
approval, other writes are blocked) → plan audience → requester roles → time window. The time window is checked
again when an approver approves; outside it the request stays pending.

## State

- **Postgres** (`db/migrations`, applied by the gateway at boot under an advisory lock): vendors, tenants,
  `tenant_secrets` (envelope-encrypted upstream credentials), approvals, `audit_heads` and append-only
  `audit_entries`. Request traffic runs as `facet_app`, which has row-level security on every tenant table and no
  UPDATE or DELETE on audit entries; migrations and provisioning use the admin connection.
- **Redis**: session revocation list and per-session rate limits (reads 300/min, writes 20/min, session issuance
  600/min per vendor by default).
- **Keys** (development: `.facet/`, created with mode 0600): the local KMS master key and the Ed25519 session
  signing key. Production supplies them; the KMS interface takes Vault or a cloud KMS later.

## Element versions and pinned embeds (M4b)

- `GET /v1/elements/:element/mapping`: the published mapping an embed binds with (schema only, reasons
  stripped), for the element's current version or, with a pin, the archived one.
- An embed sends `facet-element-version: 1.0.0` to keep the shape it was built for. After the render policy
  projects the response with the current manifest, the gateway undoes every rename recorded in the
  manifest's changelog since that version. Renames only; a hidden field stays hidden. Unknown versions:
  `404 version_unavailable`.
- `FACET_CONFIG_DIR` (manifests, policies, mappings) and `FACET_SPEC_ROOT` (root of `specs/`) default to the repo.

## Configuration

See `.env.example`. In production (`NODE_ENV=production`) the database URLs, Redis URL, allowed origins and the
app-role password are required, the memory store is refused and nothing is seeded.

## Tests

```
pnpm vitest run --project gateway                       # memory stores
FACET_TEST_DATABASE_ADMIN_URL=postgres://facet:facet_local_dev@127.0.0.1:5432/facet \
FACET_TEST_REDIS_URL=redis://:facet_local_dev@127.0.0.1:6379 \
pnpm vitest run --project gateway                       # plus Postgres (RLS, append-only, app role) and Redis
pnpm test:tenant-escape                                 # every gateway route, tenant A against tenant B
```
