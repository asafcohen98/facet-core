# Put Cordon in front of your product's AI surface in a day

For a SaaS vendor whose customers' employees, and the AI agents working for them, use the vendor's
product. You run Cordon next to your API. Your customers keep signing in the way they do today.

## What you need before you start

- **Your sign-in:** an OIDC provider (Okta, Auth0, Entra ID, WorkOS, Cognito, Keycloak) that already
  federates your customers' SSO and puts the customer's id in the token (for example `org_id`).
- **Your API:** an OpenAPI file for the operations a screen reads and an action runs.
- **Somewhere to run three containers:** Cordon, its console and Postgres (`deploy/pilot`, or the Helm
  chart in [operations.md](operations.md)).

Prefer one file to a page of settings: [stack.md](stack.md) puts the whole setup in `cordon.yaml`.

## 1. Install (30 minutes)

```bash
cd deploy/pilot
cp .env.example .env
cp /path/to/your-manifest.yaml config/manifest.yaml
cp /path/to/your-openapi.yaml config/openapi.yaml
docker compose run --rm check
docker compose up -d
```

The check tells you, step by step, what is not answering yet and how to fix it. The rest of this page
fills in `.env`; [pilot-install.md](pilot-install.md) has every line.

## 2. Sign-in (30 minutes)

```bash
CORDON_IDENTITY_PROVIDER=oidc
CORDON_OIDC_ISSUER=https://login.your-product.com/
CORDON_OIDC_JWKS_URL=https://login.your-product.com/.well-known/jwks.json
CORDON_OIDC_AUDIENCE=cordon
CORDON_OIDC_TENANT_CLAIM=org_id      # which of your customers this person belongs to
CORDON_OIDC_ROLES_CLAIM=roles
```

Each of your customers is a tenant in Cordon: its own activity log, flags, budgets and rules.

## 3. Your screens and actions (30 minutes)

Start from your OpenAPI file instead of a blank page:

```bash
pnpm manifest:generate /path/to/your-openapi.yaml --out config/manifest.yaml
```

The draft has one widget for each kind of record your API lists or reads, its fields, and the actions
your API takes on one record, including any endpoint that answers allow, approval or block before an
action. It runs as it is, and safely: fields that look sensitive (email, phone, card, notes, IP
addresses) are masked or hidden, only fields that name a record (title, status, number) reach the AI
model, each widget and action needs its own permission, and every action through an AI agent waits for
a person's approval (a delete is never offered to agents). It also passes the contract check against the
same file.

The command lists what only you can decide, usually a dozen lines:

- the permission names your API already checks, in place of the drafted `alerts:read` or
  `invoices:create_refund` (until you rename them, no button shows);
- your role names, in place of `admin`, for who sees restricted fields and who approves;
- limits and approval amounts on money fields;
- which actions agents may take without an approval.

An action's inputs follow your API's request body: numbers and text become fields, a string your API
limits to a short list (`enum`) becomes a picker, and a boolean becomes a switch. The Action Gate
accepts only the listed values and true or false, whatever the agent or the page sends, and the
contract check fails if the manifest offers a value your API does not take.

It also lists what it left out, such as an action whose body is not a simple form, so you can add it by
hand.

What a record holds inside it is drafted too, one field per plain value: `address.city`,
`address.country.code`, and through the lists a record holds, `shippingZones.edges[].node.name` (`[]` marks
a list; the field's value is then one value per item). Each is decided like any other field, so an
address starts hidden from everyone but `admin`. Only plain values pass: a field never carries an object
it does not name. Names that look private (`privateMetadata`) stay inside Cordon.

Cordon asks a GraphQL API for only the fields the manifest maps, and the values its rules read. A field
you withhold is not even fetched, and one the API keeps from Cordon's own account does not stop the rest.

A large API makes a large draft. To start from one part of it, name the paths to keep:

```bash
pnpm manifest:generate stripe.json --only /v1/invoices --out config/manifest.yaml
```

### Tried on real APIs

`scripts/eval-manifest-generator.ts` runs the generator on public OpenAPI files (from APIs.guru's
`openapi-directory` package) and checks every draft against its own file. On 18 of them each draft
loads and passes the contract check. Across them the drafts hold 29 pickers and 51 switches:

| API | Operations | Screens | Actions |
| --- | ---: | ---: | ---: |
| Stripe | 452 | 98 | 96 |
| GitHub | 845 | 169 | 55 |
| Jira | 499 | 106 | 56 |
| GitLab | 358 | 40 | 10 |
| Zoom | 373 | 113 | 15 |
| Box | 258 | 51 | 23 |
| SendGrid | 334 | 68 | 21 |
| DocuSign | 402 | 84 | 2 |
| Asana | 167 | 27 | 6 |
| DigitalOcean | 290 | 51 | 7 |
| Mailchimp | 272 | 64 | 0 |
| Netlify | 120 | 31 | 36 |
| Vercel | 112 | 22 | 8 |
| Slack | 174 | 9 | 0 |
| NetBox | 844 | 99 | 0 |
| Notion | 13 | 4 | 0 |
| Trello | 324 | 0 | 0 |
| Okta | 19 | 0 | 0 |

What it can't draft yet:

- screens for an API whose file describes no responses (Trello, Okta): there are no fields to show;
- actions that sit outside the record's own path, as in RPC-style APIs (Slack's `chat.update`) or
  Mailchimp's `/actions/...` paths;
- actions whose body is form-encoded (Stripe): the command lists them, and Cordon sends JSON today.

## 4. Your API trusts Cordon, call by call (1 hour)

```bash
CORDON_BACKEND_URL=https://api.your-product.internal
CORDON_BACKEND_OPENAPI=/config/openapi.yaml   # already set in deploy/pilot
CORDON_BACKEND_AUTH=cordon-jwt
CORDON_BACKEND_AUDIENCE=your-product-api
```

Each call carries a 60-second token Cordon signs, naming the customer (`tenant_id`), the person (`sub`),
the agent acting for them (`act.sub`) and the activity-log entry (`audit_ref`). In your API, check it
against `https://<cordon>/.well-known/jwks.json` and take the customer from the token:

```ts
import { createRemoteJWKSet } from 'jose';
import { createCordonAssertionVerifier } from '@facet/adapters';

const verify = createCordonAssertionVerifier({
  keys: createRemoteJWKSet(new URL('https://cordon.your-product.com/.well-known/jwks.json')),
  issuer: 'https://cordon.your-product.com',
  audience: 'your-product-api',
});
const caller = await verify(bearerToken); // { tenantId, userId, agent?, auditRef? }
```

Writes carry `Idempotency-Key`; run each key once and return the first answer on a repeat.

## 5. Rules and flags you already have (1 hour)

Point the policy webhook and flags at what you run today (`CORDON_POLICY_PROVIDER=webhook` or `opa`,
`CORDON_FLAG_PROVIDER=http` or `openfeature`). [connect-your-idp.md](connect-your-idp.md) has the
request and answer of each.

## 6. Agents (1 hour)

Run the MCP server and the OAuth broker ([mcp-sign-in.md](mcp-sign-in.md)). Each employee adds
`https://cordon.your-product.com/mcp` to Claude or ChatGPT and signs in with their own account. The
agent then gets less than its person: it never sees capability tokens, actions are buttons the person
clicks, and `agents: approval` or `never` narrows it further.

## 7. Per customer (when a customer asks)

- **Stricter rules:** `CORDON_TENANT_RULES` hides fields, lowers an approval threshold, keeps an action
  from agents or turns it off, for one customer. It can never loosen the manifest.
- **Budgets:** `CORDON_TENANT_LIMITS`, `CORDON_PERSON_ACTIONS_PER_MINUTE`.
- **Their own copy of the log:** Export JSON/CSV in the console, or `CORDON_AUDIT_WEBHOOKS` to their SIEM.

## Done when

- The console's Integrations page shows every part green.
- A person with a small role sees a masked field and no action; a person with a bigger role can act.
- An action through Claude lands in the activity log with the agent named, and Verify says the chain holds.
