# Connect Cordon to your IdP

## Providers: one setting per seam

Cordon talks to the company's stack through three small provider interfaces (`packages/adapters/src/providers`):
`IdentityProvider.verify(token)`, `PolicyProvider.authorize(req, { bypassCache })` and
`FlagProvider.evaluate(key, ctx, { bypassCache })`. Each is chosen by one variable; all default to `demo`, which
runs the demo exactly as before.

| Variable | Values | Settings |
|---|---|---|
| `CORDON_IDENTITY_PROVIDER` | `demo`, `oidc` | `CORDON_OIDC_JWKS_URL`, `CORDON_OIDC_ISSUER`, `CORDON_OIDC_AUDIENCE`, `CORDON_OIDC_TENANT_CLAIM` (default `tid`), `CORDON_OIDC_ROLES_CLAIM` (default `roles`, e.g. `groups`), `CORDON_OIDC_EMAIL_CLAIM`, `CORDON_OIDC_CLAIMS` (comma list), `CORDON_OIDC_FIXED_TENANT` |
| `CORDON_POLICY_PROVIDER` | `demo`, `webhook`, `opa` | webhook: `CORDON_POLICY_WEBHOOK_URL`, `CORDON_POLICY_WEBHOOK_SECRET` (HMAC); opa: `CORDON_OPA_URL`, `CORDON_OPA_POLICY_PATH` (default `cordon/allow`), `CORDON_OPA_TOKEN` |
| `CORDON_FLAG_PROVIDER` | `demo`, `openfeature`, `http` | openfeature: flagd via `CORDON_FLAGD_FILE` or `FLAGD_HOST`; http: `CORDON_FLAGS_HTTP_URL`, `CORDON_FLAGS_HTTP_TOKEN` (Bearer) or `CORDON_FLAGS_HTTP_HMAC_SECRET` |
| | | `CORDON_PROVIDER_TIMEOUT_MS` (default 150), `CORDON_RENDER_CACHE_TTL_MS` (default 15000) |

**Fail closed.** A token that is missing, expired or not signed by the IdP's JWKS is refused. A policy call that
times out, answers anything but HTTP 200, or has no boolean `allow` denies; a flag call that fails is `false`.

**Cache.** The Render Gate may answer from a cache per (tenant, user, permission or flag) for
`CORDON_RENDER_CACHE_TTL_MS`. The Action Gate and approvals always pass `bypassCache: true`, so a permission or
flag taken away blocks the next click even while an open screen still shows the button.

**Webhook contract.** `POST` JSON `{ subject: { id, roles, email?, claims }, tenantId, action, resource, context }`,
with `X-Cordon-Signature: sha256=<hex HMAC-SHA256 of the exact body>` when a secret is set. Answer
`{ allow: boolean, reason?: string, ruleCode?: string }`; a `ruleCode` shows in the audit log as `policy:<ruleCode>`.
OPA gets the same object as `{ input }` at `POST /v1/data/<policy_path>` and answers `result: true` or
`result: { allow, reason }`. The http flag endpoint gets `{ key, context: { targetingKey, tenantId, roles } }` and
answers `{ value: boolean }`.

## Your backend, from configuration

```bash
CORDON_BACKEND_URL=https://billing.internal
CORDON_BACKEND_OPENAPI=/config/openapi.yaml    # operations by operationId; or CORDON_BACKEND_OPS=/config/ops.yaml
CORDON_BACKEND_AUTH=client-credentials         # or service-key (CORDON_BACKEND_SERVICE_KEY), or none
CORDON_BACKEND_TOKEN_URL=https://idp.example/oauth2/token
CORDON_BACKEND_CLIENT_ID=cordon
CORDON_BACKEND_CLIENT_SECRET=…                 # from your secret store
CORDON_BACKEND_SCOPE=billing.read billing.write
CORDON_BACKEND_TENANT_HEADER=x-org             # default x-tenant-id; the user goes in CORDON_BACKEND_USER_HEADER
```

From an OpenAPI file Cordon takes each operation's method and path, its `in: query` parameters and the
properties of its JSON request body; nothing else is ever sent. A YAML ops file has the same shape:
`ops: { getTicket: { method: GET, path: /tickets/{id} } }`. If the manifest names an operation that is not
there, the proxy does not start. Client-credentials tokens are kept until 30 s before they expire.

The sections below describe the earlier `FACET_AUTH=oidc` settings, which still work.

Cordon verifies each end user's access token with your IdP's published keys (OpenID Connect discovery
and JWKS), then reads who they are from claims you name. It stores no users, roles or passwords.

```bash
FACET_AUTH=oidc
FACET_OIDC_ISSUER=…          # exactly the token's `iss`
FACET_OIDC_AUDIENCE=…        # the API identifier in `aud` (comma-separated for several)
FACET_OIDC_PERMISSIONS=/etc/cordon/permissions.json
FACET_OIDC_TENANT_CLAIM=…    # default tid
FACET_OIDC_ROLES_CLAIM=…     # default roles
# optional
FACET_OIDC_FIXED_TENANT=acme           # one organisation (an internal copilot): ignore the tenant claim
FACET_OIDC_ATTRIBUTES=department,region # claims a manifest condition may read as user.<name>
FACET_OIDC_SCOPES_ARE_PERMISSIONS=1    # an OAuth scope also grants the permission of the same name
```

`permissions.json` maps your roles to the permissions the manifest asks for:

```json
{ "viewer": ["invoices:read"], "support": ["invoices:read", "refunds:create"], "finance_manager": ["invoices:read", "refunds:create", "credits:read"] }
```

What is checked on every call: the signature against the IdP's current keys (rotated keys are picked up
without a restart), the issuer, the audience, expiry (30 s of clock skew), an asymmetric algorithm (never
`none` or a shared secret), and a tenant. Discovery must come from the issuer itself over https.

| IdP | Issuer | Audience | Roles claim | Tenant claim |
|---|---|---|---|---|
| Okta (custom authorization server) | `https://{domain}/oauth2/{server}` | the server's audience, e.g. `api://cordon` | add a `groups` claim (Groups claim filter) | a custom claim such as `org_id`, or `FACET_OIDC_FIXED_TENANT` |
| Auth0 | `https://{tenant}.auth0.com/` (with the trailing slash) | the API identifier | a namespaced claim set by an Action, e.g. `https://acme.com/roles` | `org_id` (Auth0 Organizations) |
| Microsoft Entra ID | `https://login.microsoftonline.com/{tenant-id}/v2.0` | the app's `api://{app-id}` or client id | `roles` (app roles) | `tid` |
| Keycloak | `https://{host}/realms/{realm}` | add an audience mapper for `cordon` | `realm_access.roles` (a dotted path is followed) | a user-attribute mapper, e.g. `org` |

## A live policy engine (OPA)

With the IdP alone, a role changes only when the user gets a new token. To make a role taken away apply
to the very next render or click, as in the demo, let Open Policy Agent decide:

```bash
FACET_POLICY=opa
FACET_OPA_URL=http://opa:8181   # on the private network next to the proxy
FACET_OPA_PACKAGE=cordon        # optional; data.cordon.roles and data.cordon.allow
FACET_OPA_TOKEN=…               # optional, when OPA runs with --authentication=token
```

On every call Cordon asks `data.cordon.roles` (input `user`: id, tenant, token roles, attributes) and,
per permission, `data.cordon.allow` (input `user`, `permission`, `resource`), which answers `true` or
`{ allow, reason }`. If OPA does not answer, the user gets no roles and every check is denied.
`config/opa/cordon.rego` is an example policy with the demo company's roles. With OPA in place,
`FACET_OIDC_PERMISSIONS` is not needed.

## Who may change the manifest

Changes to the manifest go through `/v1/admin/manifest` with the admin's own token from the same IdP.
Give two kinds of people the permissions, in `FACET_OIDC_PERMISSIONS` or your policy engine:

```json
{ "cordon_admin": ["cordon:manifest.propose", "cordon:manifest.approve"] }
```

One admin proposes (`POST /v1/admin/manifest/proposals` with the YAML and a note), a different one
approves (`POST …/proposals/:id/approve`); nobody can approve their own, and a proposal made against an
older version is refused. Going back to a version that was in force (`POST /v1/admin/manifest/rollback`)
takes one admin. Every step is in the `_cordon` audit chain, and each tenant's chain in
`FACET_TENANTS` (comma-separated) also records each applied change. With `FACET_OPENAPI` set, a
proposal that does not match the backend's OpenAPI is refused. A restarted proxy takes on the latest
approved version from the store, not the file it booted with.

## Or Cerbos

To keep roles in the IdP and let a Cerbos PDP decide each permission:

```bash
FACET_POLICY=cerbos
FACET_CERBOS_URL=http://cerbos:3592   # on the private network next to the proxy
FACET_CERBOS_TENANT_SCOPE=1           # optional: the tenant becomes the Cerbos scope, for per-tenant policies
FACET_CERBOS_POLICY_VERSION=…         # optional
```

A permission `invoices:read` is asked as action `read` on a resource of kind `invoices` (id `_`, or the
resource's own id when there is one), with the user's roles and attributes plus `tenant`. Anything other
than `EFFECT_ALLOW`, or no answer, denies. `config/cerbos/` has example policies for the demo company.
A policy change in Cerbos applies to the next click; send the change hook below so open screens
re-render too.

## Or Permit.io

To let a Permit PDP (the container you run next to the proxy) decide each permission:

```bash
FACET_POLICY=permit
FACET_PERMIT_PDP_URL=http://permit-pdp:7766
FACET_PERMIT_API_KEY=…                # the environment's API key; keep it in your secret store
```

A permission `invoices:read` is asked as action `read` on resource type `invoices` in the user's tenant
(`POST /allowed`). Anything but `allow: true`, or no answer, denies.

## Open screens follow changes, on every proxy instance

A screen that is already open re-renders by itself when something it depends on changes: the MCP
widget app and the console listen on `/v1/changes/stream` with the person's own token. Flag changes
reach Cordon from OpenFeature. A manifest edit comes from Cordon itself.

Roles and policy change outside Cordon, so tell it. Set a shared secret of at least 32 characters and
have your IdP's event hook (Okta event hooks, Auth0 actions, an Entra webhook) or your policy pipeline
call the hook:

```bash
FACET_CHANGES_HOOK_SECRET=…     # turns the hook on; without it the route does not exist

curl -X POST https://cordon.internal/v1/changes \
  -H "authorization: Bearer $FACET_CHANGES_HOOK_SECRET" -H 'content-type: application/json' \
  -d '{"reason":"policy","tenant":"northwind"}'   # tenant optional: all tenants
```

With `FACET_STORE=postgres`, every proxy instance on the same database shares the change through
Postgres LISTEN/NOTIFY, so it does not matter which instance gets the hook or which one a screen is
connected to. A manifest edited on one instance is loaded by the others from the snapshot that the
edit wrote to the audit log, and they check its hash before using it.
