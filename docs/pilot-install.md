# Installing Cordon for a pilot

A pilot runs Cordon next to the systems a company already has. Cordon brings three things (the proxy,
the console and a Postgres database for the activity log) and connects to four of yours:

| Yours | What Cordon does with it |
|---|---|
| Identity provider (Okta, Entra ID, Auth0, Keycloak, any OIDC) | checks each person's or agent's token; the console signs admins in |
| Policy engine (OPA, a webhook, or roles in the token) | asks whether this person may do this action, every time |
| Feature flags (OpenFeature / flagd, or an HTTP service) | turns screens and actions on per tenant or per person |
| Your backend, described by its OpenAPI file | reads the records and runs the actions, with its own service credentials |

Everything runs on one machine with Docker Compose. For Kubernetes, use the Helm chart in
[operations.md](operations.md).

## Try it first: Acme

`deploy/acme` is a complete install for Acme Corp, a fictional company, with nothing mocked on Cordon's
side: Acme's people sign in to a real Keycloak, every decision goes to a real OPA, flags come from a
flagd file, the log is in Postgres, and refunds run against Acme's own billing API.

```bash
cd deploy/acme
cp .env.example .env              # choose the passwords
docker compose up -d --build --wait
docker compose run --rm check     # the pre-flight check, against Acme's real systems
docker compose run --rm traffic   # a few days of ordinary use, through Keycloak tokens
```

Open http://localhost:8080 and sign in. Every person's password is `ACME_DEMO_PASSWORD` from `.env`:

| Person | Role in Keycloak | What they see |
|---|---|---|
| ada@acme.example | cordon_admin | the pilot console: overview, rules, the log, every approval |
| fiona@acme.example | finance_manager | card numbers and notes; approves refunds over $500 |
| sam@acme.example | support | contact emails; refunds up to $500 |
| vera@acme.example | viewer | invoices only, with contacts masked |

Then change something where Acme would change it and watch Cordon follow, with no restart:

- **A role**, in Keycloak (http://localhost:8180, user `admin`): move Sam to `viewer` and his next screen
  loses the Refund button.
- **A grant**, in `opa/acme.rego`: take `refunds:create` away from `support` and run
  `docker compose restart opa`.
- **A flag**, in `config/flags.json`: turn `credits_panel` off and the Account credits screen goes.

## Your own install

```bash
cd deploy/pilot
cp .env.example .env
cp /path/to/your-manifest.yaml config/manifest.yaml
cp /path/to/your-openapi.yaml config/openapi.yaml
docker compose run --rm check
docker compose up -d
```

`.env.example` explains every line. In short:

1. **Sign-in.** Register Cordon in your IdP: an API (audience) for the proxy, and a single-page app with
   PKCE for the console, with the console's address as its redirect. Fill in the `CORDON_OIDC_*` lines.
2. **Policy.** Point `CORDON_POLICY_PROVIDER` at OPA or your webhook. The input Cordon sends is in
   `deploy/acme/opa/acme.rego`, which you can start from. The admin permissions are listed in
   [operations.md](operations.md#admin-console-and-sign-in).
3. **Flags.** A flagd file or service, or an HTTP endpoint. Cordon sends `targetingKey` (the person),
   `tenantId` and `roles`.
4. **Backend.** `CORDON_BACKEND_URL`, your OpenAPI file, and how Cordon authenticates to it: a short-lived
   token Cordon signs per call (`cordon-jwt`, see [onboarding.md](onboarding.md)), OAuth client
   credentials, or a service key.
5. **The manifest** says which screens exist, who sees which field, and what each action needs. Start
   from `config/manifest.billing.yaml`; the check tells you if it names anything your OpenAPI file lacks.
   With client credentials or a service key, your API sees Cordon and not the person, so each screen
   also says which records are the person's (`access`, see [record-access.md](record-access.md)).
   Cordon does not start until every screen does.
6. **A staging or test install** sets `CORDON_ENVIRONMENT`; it then refuses to start with a remote
   database or production's secrets, unless they are its own (`CORDON_ENVIRONMENT_ISOLATED=1`).

The check tests every setting and connection and prints a fix for each failure, for example:

```
ok    Sign-in provider: Its signing keys load (2).
fail  Policy engine: opa:8181 did not answer.
        → Check that CORDON_OPA_URL is right and reachable from Cordon.
```

Once it passes, `docker compose up -d`. The console's Setup page shows the same checks live, and the
Pilot report page gives the numbers to review at the end of the pilot.

## Network: what Cordon connects to

Cordon calls only the addresses in your `.env`: your IdP's keys, your policy engine, your flag service, your
backend (and its token endpoint), your audit collector if you set one, and its own Postgres. It sends no
telemetry, checks for no updates and calls nothing of the vendor's. The check lists every destination under
"Where Cordon connects", and a test in the repository (`packages/proxy/src/egress.test.ts`) fails the build
if Cordon's code gains an address of its own or a telemetry or analytics library.

The console runs in your admins' browsers with a Content-Security-Policy that lets the page call only the
proxy and your IdP. If your IdP's token or key endpoints are on another host than its issuer, add that
host to `CORDON_CONSOLE_CONNECT`.

The ports listen on this machine only (`CORDON_BIND=127.0.0.1`). Put your TLS reverse proxy or load
balancer in front of the proxy (4000), the console (8080) and the MCP server (4100); Postgres is never
published. The check warns when a public address is plain http.

A company install (`FACET_DEMO=0`, as the pilot kit sets) refuses to start while sign-in is still the
demo's, so a missed line never leaves a demo running where you expected your own IdP.

## What stays with you

Cordon never holds your users' passwords or your backend's data beyond the snapshots in the log: the
exact screens people saw, with only the fields they were allowed. Encrypt them with
`CORDON_SNAPSHOT_KEYS` (`openssl rand -base64 32`) and expire them with `CORDON_SNAPSHOT_RETENTION_DAYS`
(30 in `.env.example`); the check warns while either is unset. Keep the
`cordon-keys` volume: it holds the key that signs action tokens, and a new key on every restart would
cut off any action in flight.
