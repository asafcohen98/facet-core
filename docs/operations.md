# Running Cordon in your own environment

This guide is for the team that runs Cordon inside a company: the images, the Helm chart, the
settings, the secrets, and how to rotate the signing key without dropping a request.

## What you deploy

| Piece | Image target | Port | Needs |
|---|---|---|---|
| Proxy (Render Gate, Action Gate, audit, manifest governance) | `proxy` | 4000 | Postgres, Redis, your IdP, policy and flag services, your backend |
| MCP Apps server (widgets inside an MCP host) | `mcp` | 4100 | the proxy |
| Console (admin and demo harness, static files) | `console` | 8080 | the proxy URL at build time |

Build them from the repository root:

```bash
docker build --target proxy   -t ghcr.io/your-org/cordon-proxy:0.1.0 .
docker build --target mcp     -t ghcr.io/your-org/cordon-mcp:0.1.0 .
docker build --target console -t ghcr.io/your-org/cordon-console:0.1.0 \
  --build-arg VITE_FACET_PROXY_URL=https://cordon.internal.example .
```

The images run as a non-root user (uid 1000) and work with a read-only root filesystem; they
only need `/tmp` and `/app/.facet` writable. CI builds all three on every push, starts the proxy
image and checks `/healthz` and `/.well-known/jwks.json`.

## Helm

```bash
helm install cordon deploy/helm/cordon -n cordon \
  --set image.registry=ghcr.io/your-org --set image.tag=0.1.0 \
  --set-file manifest=config/manifest.yaml \
  --set-file openapi=config/backend-openapi.yaml
```

The chart creates the proxy and MCP Deployments and Services, a ConfigMap with the manifest (and
OpenAPI file), and mounts your secrets. Pods run as non-root with a read-only root filesystem and
all Linux capabilities dropped. Add your own Ingress or Gateway in front of the two Services.

Two Secrets are yours to create; the chart never holds a secret value:

- `proxy.existingSecret` (default `cordon-env`): environment variables such as `DATABASE_URL`,
  `REDIS_URL`, `CORDON_BACKEND_CLIENT_SECRET`, `CORDON_POLICY_WEBHOOK_SECRET`,
  `CORDON_FLAGS_HTTP_TOKEN`, `CORDON_OPA_TOKEN`, `CORDON_SNAPSHOT_KEYS`, `FACET_CHANGES_HOOK_SECRET`.
- `signingKey.secretName` (default `cordon-signing-key`): `signing.pem` and `signing.pub.pem`,
  plus any older public keys still accepted during a rotation.

## Settings

Everything defaults to the self-contained demo. A company sets these:

| Area | Variables |
|---|---|
| Identity | `CORDON_IDENTITY_PROVIDER=oidc`, `CORDON_OIDC_JWKS_URL`, `CORDON_OIDC_ISSUER`, `CORDON_OIDC_AUDIENCE`, `CORDON_OIDC_TENANT_CLAIM`, `CORDON_OIDC_ROLES_CLAIM`, `CORDON_OIDC_FIXED_TENANT`, `CORDON_OIDC_USER_CLAIM` (the claim that names a person in the log, such as `email`; default `sub`) |
| Policy | `CORDON_POLICY_PROVIDER=opa` (`CORDON_OPA_URL`, `CORDON_OPA_POLICY_PATH`) or `webhook` (`CORDON_POLICY_WEBHOOK_URL`, `CORDON_POLICY_WEBHOOK_SECRET`) |
| Flags | `CORDON_FLAG_PROVIDER=openfeature` (flagd: `FLAGD_HOST`, `FLAGD_PORT`, or `CORDON_FLAGD_FILE`) or `http` (`CORDON_FLAGS_HTTP_URL`, `CORDON_FLAGS_HTTP_TOKEN` or `CORDON_FLAGS_HTTP_HMAC_SECRET`) |
| Timing | `CORDON_PROVIDER_TIMEOUT_MS` (default 150), `CORDON_RENDER_CACHE_TTL_MS` (default 15000; the Action Gate never uses the cache) |
| Backend | `CORDON_BACKEND_URL`, `CORDON_BACKEND_OPENAPI` or `CORDON_BACKEND_OPS`, `CORDON_BACKEND_AUTH=cordon-jwt` (with `CORDON_BACKEND_AUDIENCE`) / `service-key` / `client-credentials` / `none`, `CORDON_BACKEND_TOKEN_URL`, `CORDON_BACKEND_CLIENT_ID`, `CORDON_BACKEND_CLIENT_SECRET`, `CORDON_BACKEND_SCOPE`, `CORDON_BACKEND_TENANT_HEADER`, `CORDON_BACKEND_USER_HEADER` |
| Agents (MCP) | `CORDON_VIEW_SECRET`: signs the key each open widget gets; set the same value on every instance of the MCP server, so a widget opened on one instance can call another |
| Widget checks | `CORDON_WIDGET_CHECK_FILES`: check reports (report.json) the deployment ships, recorded at start-up for the console's Widgets page when new. Reports can also be sent with `widget:extract --check --publish` |
| Storage | `FACET_STORE=postgres` + `DATABASE_URL`; `FACET_CAPABILITIES=redis` + `REDIS_URL` |
| Signing | `CORDON_SIGNING_KEY` (path to the private key, public key beside it as `.pub.pem`), `CORDON_SIGNING_ALSO_ACCEPT` (comma-separated public key files) |
| Limits | `CORDON_RATE_LIMIT_PER_MINUTE` (default 600), `CORDON_ACTION_RATE_LIMIT_PER_MINUTE` (default 60), per caller and per instance; 0 turns them off. `CORDON_TRUST_PROXY=1` (or the load balancer's addresses) behind an ingress |
| Snapshots | `CORDON_SNAPSHOT_RETENTION_DAYS` (purge render payloads older than this; audit entries stay and still verify), `CORDON_SNAPSHOT_KEYS` (comma-separated `openssl rand -base64 32` keys; the first encrypts, all decrypt) |
| Serving | `FACET_HOST`, `FACET_PORT`, `FACET_MANIFEST`, `FACET_DEMO=0` (turns off the demo routes) |

The proxy refuses to start when the manifest calls a backend operation that the OpenAPI file or
ops file does not define, and every provider fails closed: an unreachable or malformed answer
denies the request and the audit log records why.

## Rotating the signing key

Capabilities and approval signatures carry the id of the key that signed them, and each instance
publishes the keys it accepts at `/.well-known/jwks.json`. A rotation needs no downtime:

1. Make the new pair with `pnpm keys:new <path>` (it refuses to overwrite a file). Add the new
   public key to `CORDON_SIGNING_ALSO_ACCEPT` on every instance and roll them out. Nothing is
   signed with it yet.
2. Point `CORDON_SIGNING_KEY` at the new private key and add the old public key to
   `CORDON_SIGNING_ALSO_ACCEPT`. Roll out. Instances now sign with the new key and still accept
   capabilities and approvals signed with the old one.
3. Once the old key is past its useful life (capabilities live 90 seconds; keep it longer if
   pending approvals were signed with it), remove the old public key and roll out again.

Approvals and audit entries signed with an old key stay verifiable as long as that public key is
kept somewhere you can check against; keep retired public keys with your audit records.

## Logs

Proxy logs are JSON lines with the request id, method, route and status. Authorization headers,
cookies and signatures are redacted, and query strings, bodies and client addresses are never
written, so the logs hold no tokens and no customer data. What a person saw lives only in the audit
log and its snapshots.

## Upgrades

Roll the proxy one pod at a time (the chart's Deployment does this). Several proxies share state
through Postgres and Redis, and a manifest change on one reaches the others through Postgres
LISTEN/NOTIFY. Run `pnpm manifest:check` against the new manifest and your OpenAPI file in your
own CI before a manifest change ships.

## Admin console and sign-in

One console image serves any company: it reads its settings when the container starts, from
`CORDON_PROXY_URL`, `CORDON_OIDC_ISSUER`, `CORDON_OIDC_CLIENT_ID` and, if needed, `CORDON_OIDC_SCOPE` and
`CORDON_OIDC_TOKEN`. They are written to `/cordon-config.json`, which holds addresses and the public client
id only. With an issuer set, the console is the admin console (no demo harness). The pilot kit in
[pilot-install.md](pilot-install.md) sets them for you.

You can also bake them into the image at build time:

```bash
docker build --target console -t ghcr.io/your-org/cordon-console:0.1.0 \
  --build-arg VITE_FACET_PROXY_URL=https://cordon.internal.example \
  --build-arg VITE_CORDON_OIDC_ISSUER=https://acme.okta.com/oauth2/default \
  --build-arg VITE_CORDON_OIDC_CLIENT_ID=0oa-cordon-console \
  --build-arg VITE_CORDON_OIDC_SCOPE="openid profile email api://cordon/admin" .
```

Register the console in your IdP as a single-page app (authorization code with PKCE, no client
secret) with the console's address as the redirect and sign-out URI. The console sends the access
token to the proxy (set `VITE_CORDON_OIDC_TOKEN=id_token` if your IdP only gives the proxy's audience
in the ID token), so its audience must be the one in `CORDON_OIDC_AUDIENCE`. Add the console's address
to `FACET_ALLOWED_ORIGINS` on the proxy.

Who can do what comes from your roles, through the policy provider:

| Permission | Lets an admin |
|---|---|
| `cordon:audit.read` | read their own tenant's log, verify it, and open what a person saw (a customer's own admin) |
| `cordon:audit.read.all` | do the same for every tenant and read the log of manifest changes (keep it for an auditor, if anyone) |
| `cordon:usage.read.all` | see every tenant's counts and the stack's health, with no entries or payloads (the vendor's own staff) |
| `cordon:manifest.propose` | propose a manifest change |
| `cordon:manifest.approve` | approve or reject someone else's change, and restore an earlier version |

The console is the vendor's backoffice: it shows counts, rules, integrations and the report, never a
customer's log entries or what a person saw. Those belong to the customer, so their own admin reads them in
the vendor's app with `<CordonActivity>` from `@facet/embed/react`, and approves requests there with
`<CordonApprovals>`. Opening what a person saw is written to that tenant's log with the reader's name, so
viewing it is itself audited.

## Calls to the company's backend

With `CORDON_BACKEND_AUTH=cordon-jwt`, Cordon sends no standing key. Each call carries a token Cordon
signs with its own key (Ed25519, 60 seconds, a fresh `jti` each time) that names:

| Claim | Meaning |
|---|---|
| `iss` | Cordon (`CORDON_PUBLIC_URL`) |
| `aud` | this backend (`CORDON_BACKEND_AUDIENCE`): a token for one backend is refused by another |
| `sub`, `tenant_id` | the person and their organisation; the backend takes the tenant from here, not from a header |
| `act.sub` | the AI agent acting for the person, when there is one |
| `audit_ref` | the render, capability or approval id, which Cordon's activity log records as `requestId` |

The backend checks it against Cordon's keys at `/.well-known/jwks.json`
(`createCordonAssertionVerifier` in `@facet/adapters` does this in a few lines). Every write also
carries `Idempotency-Key: cordon-<capability id>` (or `cordon-approval-<approval id>` for an approved
request), the same on every retry, so a backend that honours it never runs an action twice.

## Budgets per organisation and per person

Besides the per-caller limits, Cordon can hold each organisation and each person to a budget a minute,
counted after the token is verified: `CORDON_TENANT_ACTIONS_PER_MINUTE`,
`CORDON_PERSON_ACTIONS_PER_MINUTE`, `CORDON_TENANT_RENDERS_PER_MINUTE`, and per organisation
`CORDON_TENANT_LIMITS='{"acme": {"actionsPerTenant": 120}}'`. A spent budget answers 429 with
Retry-After, and a refused action is in the activity log (`limit:person-actions`,
`limit:tenant-actions`). Budgets are counted per instance.

## Rules a customer organisation adds

A vendor's customers can be held to stricter rules than the manifest, one organisation at a time:
`CORDON_TENANT_RULES` (JSON) or `CORDON_TENANT_RULES_FILE`:

```json
{
  "northwind": {
    "hide": ["invoices.card_last4"],
    "actions": {
      "invoices.refund": { "approvalAbove": { "input": "amount", "above": 250 }, "agents": "never" },
      "credits.issue_credit": { "off": true }
    }
  }
}
```

They only ever narrow: hide a field, send an action for approval sooner, keep it from AI agents, or turn
it off. An entry that would loosen anything is refused when Cordon starts. Decisions name the rule as
`tenant:<organisation>#<widget>.<action>.<what>` in the activity log. Approvals use the manifest's
approvers for that action; with none, the action is refused instead.

## Each organisation's activity log, in its own systems

- **Export:** Activity log › Export JSON / Export CSV in the admin console, or
  `GET /v1/admin/audit/export?tenant=<org>&format=ndjson|csv` with an admin token. The NDJSON file is every
  entry with its place in the chain, then a `chain-head` line: the count, the head hash, whether the chain
  verified, and a signature by Cordon's key (a JWT that `/.well-known/jwks.json` verifies). Exporting is
  itself an entry in that organisation's log.
- **Webhook:** `CORDON_AUDIT_WEBHOOKS='{"northwind": {"url": "https://siem.northwind.example/cordon", "secret": "<32+ chars>"}}'`.
  Each new entry is POSTed in order, signed (`x-cordon-signature: sha256=<HMAC of the body>`), with
  `seq`, `prevHash` and `hash` so the receiver can tell nothing is missing. Delivery is best effort with
  three retries; an export re-syncs a receiver that missed entries.
