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
