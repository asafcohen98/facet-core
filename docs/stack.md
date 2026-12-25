# Your setup in one file: cordon.yaml

Everything Cordon needs to know about your product can live in one file in your repository: your app and
the framework it is built with, your API, how your customers sign in, where permissions and flags come
from, which AI hosts your customers use, and where each customer's activity log goes. Point Cordon at it
with `CORDON_STACK=/config/cordon.yaml`.

```yaml
version: 1
product: Acme Billing
publicUrl: https://cordon-api.acme.example
frontend:
  - { name: Acme Billing, framework: react, app: apps/web }        # react, vue, svelte or angular
api:
  url: https://api.internal.acme.example
  openapi: /config/openapi.yaml
  auth: { kind: client-credentials, tokenUrl: https://login.acme.example/oauth2/token, clientId: cordon, clientSecret: "${BACKEND_CLIENT_SECRET}" }
manifest: /config/manifest.yaml
signIn: { kind: oidc, issuer: https://login.acme.example/, jwksUrl: https://login.acme.example/.well-known/jwks.json, audience: cordon, tenantClaim: org_id, rolesClaim: roles }
policy: { kind: opa, url: http://opa.internal:8181, policyPath: cordon/allow }
flags: { kind: http, url: https://flags.internal/cordon, token: "${FLAGS_TOKEN}" }
store: { kind: postgres, url: "${DATABASE_URL}" }
agents:
  mcpUrl: https://mcp.acme.example/mcp
  hosts: [claude, chatgpt, copilot]
audit:
  retentionDays: 90
  webhooks:
    northwind: { url: https://siem.northwind.example/cordon, secret: "${NORTHWIND_WEBHOOK_SECRET}" }
tenants: [northwind, globex]
```

- **Secrets never sit in the file.** A secret field holds an `${ENV_VAR}` reference, read from the
  environment when Cordon starts. A secret written in plainly is refused, and a reference the environment
  lacks is named.
- **The environment still wins.** Every line stands for the settings in [pilot-install.md](pilot-install.md);
  a setting in the environment overrides its line, so one deployment can change one thing.
- **`docker compose run --rm check`** reads the file first, as Cordon does, and stops on a mistake.

## Your APIs, whatever they are written in

Cordon reads what your API offers from one of these, under `api` (and under each entry of `apis`):

| You have | Write | Cordon does |
| :--- | :--- | :--- |
| An OpenAPI 3 file | `openapi: /config/openapi.yaml` | reads it |
| A Swagger 2.0 file (older Java and Node services, springfox, swagger-jsdoc) | `openapi: /config/swagger.json` | converts it to OpenAPI 3 |
| A service that serves its own description | `openapi: auto` | asks the running service at the paths frameworks use, below |
| A description hosted somewhere else | `openapi: https://…/openapi.json` | fetches it at start-up (your API's key is never sent there) |
| A GraphQL API | `graphql: auto`, or `graphql: /config/schema.graphql` | introspects `url` (the GraphQL endpoint), or reads the schema; each Query and Mutation field becomes an operation |
| No description at all | `ops: /config/ops.yaml` | uses your list of `method` and `path` per operation |

`openapi: auto` tries, in order: `/openapi.json` and `/openapi.yaml` (FastAPI, Hono, Elysia, Litestar),
`/v3/api-docs` (Spring with springdoc), `/openapi/v1.json` (ASP.NET Core 9), `/swagger/v1/swagger.json`
(Swashbuckle), `/api-json` (NestJS), `/swagger.json`, `/api-docs`, `/v2/api-docs`, `/api/schema/` (Django
with drf-spectacular), and the root (PostgREST and Supabase), all under `url`. When none answers, the
message lists where it looked.

- **tRPC:** `@trpc/openapi` writes an OpenAPI 3.1 file from your router; point `openapi` at it.
- **gRPC:** grpc-gateway's `protoc-gen-openapiv2`, or `protoc-gen-connect-openapi` for Connect, writes one
  from your `.proto` files.
- **Rails, Laravel, Express:** rswag, Scramble or swagger-jsdoc write one; until then, an `ops` file.

The same goes for `pnpm manifest:generate`, which drafts your manifest from any of them, a URL included:
`pnpm manifest:generate http://localhost:8000/openapi.json --out config/manifest.yaml`.

With GraphQL, Cordon passes a record's id as `id` and fills the argument that takes it (`alertId: ID!`),
selects each record's plain fields two levels deep, takes a connection's records out of `nodes` or
`edges { node }`, and puts an action's inputs inside a mutation's single input object. A mutation that
answers with `errors` and no data is a failed action, with the API's message.

## Your BFF and third-party APIs

When your app also calls a backend-for-frontend or a third-party service, list them under `apis`. The
manifest names their operations `name.operationId`:

```yaml
apis:
  - name: bff
    url: https://app.acme.example/bff
    openapi: auto
    identity: true                        # send who asks (x-tenant-id, x-user-id), as to your API
    auth: { kind: cordon-jwt, audience: acme-bff }
  - name: payments
    url: https://api.payments.example
    openapi: https://specs.payments.example/v1/openapi.yaml
    auth: { kind: service-key, key: "${PAYMENTS_KEY}" }   # identity is off: the third party learns nothing about your customers
```

```yaml
# in the manifest
source: { op: bff.listAlerts }
execute: { op: payments.refundCharge }
```

Each API keeps its own address, description and credentials. An operation's path is added to its API's
address (`https://app.acme.example/bff` + `/v2/alerts`). The contract check reads every API's description
at once, so a field your BFF starts returning fails the check like one from your own API.

A key goes as `Authorization: Bearer <key>`. For an API that takes it in a header of its own, name it:
`auth: { kind: service-key, key: "${SEARCH_KEY}", header: x-api-key }`.

Records that live under another, like an issue under its repository (`/repos/{owner}/{repo}/issues/{index}`),
are read back and acted on at the address they were listed under: the widget's parameters go into the signed
button, so a button for `cordon/shop` issue 3 can only ever touch that issue. A form field named like the
record's id never replaces it.

## In the console

- **Stack** shows the setup as one picture, each part checked now (the same checks as Integrations), and
  downloads it as `cordon.yaml`. An install set up by environment settings gets a file written from them,
  with secrets as references, to move to one file.
- **Widgets → Connect a widget** lists what your API offers and drafts the rules for one of them with safe
  defaults (sensitive fields masked or hidden, a person's approval for every agent action). You propose
  them, and they apply once a second admin approves on Rules. Then pick the app and component, and the page
  writes the `widget:extract` command and the CI step that lift your own component and send the check's
  result back to the page ([headless.md](headless.md)).
- **Integrations** shows the MCP address your customers add to their AI host, and which customers' logs
  also go to their own collector.
- **Logs** shows every customer's activity log at a glance: whether it verifies, how much it holds and
  where else it goes. Counts only: what people saw and did stays with the customer.

The setup is for the vendor's own admins (`cordon:manifest.propose`, `.approve` or `cordon:audit.read.all`).
A customer's admin who signs in to the console sees their own company's numbers and not your setup.
