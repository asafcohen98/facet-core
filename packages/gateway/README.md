# @facet/gateway

The only place where an element session turns into an upstream call. Issues short-lived element sessions, proxies
reads, checks every write against policy, runs approvals, and keeps a hash-chained audit log per tenant.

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
| `GET /v1/upstreams/:upstream/*` | Read proxy. The path must match a read operation in the upstream's spec, its element must be in the session, and only the query parameters the spec declares are forwarded. ETag / `If-None-Match` pass through. |
| `GET /v1/actions` | Each action's decision for this session (`allow`, `approval`, `block`) with its reason and rule, so buttons show the truth. |
| `POST /v1/actions` | `{upstream, operationId, params, body?}`. `block` → 403; `approval` → 202 with a pending request; `allow` → runs and returns the upstream result. |
| `GET /v1/approvals[?status=]`, `GET /v1/approvals/:id` | The tenant's approval requests and whether this user may decide. |
| `POST /v1/approvals/:id/approve` / `reject` | `{note?}`. Approve signs the request (Ed25519 over id, request hash, approver, time), re-reads and verifies it, then makes the upstream call. No self-approval; expired requests cannot be decided. |
| `GET /v1/audit?after=&limit=`, `GET /v1/audit/verify` | The tenant's audit log and the chain verdict. Only the roles in the policy's `audit_readers`. |

Every decision (allow, approval, block, deny, refused approval) is written to the audit log with the rule that
made it, e.g. `policy:halvard#isolateHost`, `default:destructive-verb:isolate`, `session:element-not-granted`.

## Policy

`config/policies/<upstream>.yaml`, one per upstream, validated strictly at boot (unknown keys, operations or roles
fail). Actions not listed fall back to the defaults from the spec: destructive verbs (isolate, delete, disable,
revoke, wipe, quarantine) need approval, every other write is blocked.

```yaml
version: 1
upstream: halvard
defaults: { approvers: [soc-lead], approval_ttl_seconds: 86400, audit_readers: [soc-lead, auditor] }
actions:
  isolateHost: { decision: approval, requesters: [analyst, soc-lead], approvers: [soc-lead], reason: … }
  resolveAlert: { decision: allow, requesters: [analyst, soc-lead] }
```

Roles are the vendor's own; the vendor backend puts them in the session.

## State

- **Postgres** (`db/migrations`, applied by the gateway at boot under an advisory lock): vendors, tenants,
  `tenant_secrets` (envelope-encrypted upstream credentials), approvals, `audit_heads` and append-only
  `audit_entries`. Request traffic runs as `facet_app`, which has row-level security on every tenant table and no
  UPDATE or DELETE on audit entries; migrations and provisioning use the admin connection.
- **Redis**: session revocation list and per-session rate limits (reads 300/min, writes 20/min, session issuance
  600/min per vendor by default).
- **Keys** (development: `.facet/`, created with mode 0600): the local KMS master key and the Ed25519 session
  signing key. Production supplies them; the KMS interface takes Vault or a cloud KMS later.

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
