# Whose records each person reaches

Cordon often calls your API with a credential of its own: a service key, OAuth client credentials, or nothing
at all. That credential reaches **every** customer's records. The API sees Cordon, not the person.

A widget's `requires` says the person may use the widget (`alerts:read`). It does not say the record in front
of them is theirs. Without more, a person who asks for another team's list, or a record id from another
organisation, gets whatever the service credential can read. This is the failure behind several real
incidents: a check that the *app* can reach a resource, with no check that the *person* can.

So every widget (and context entry) that reads through such a credential says which records are this person's,
in `access`, and Cordon checks it itself: on every render, and again, live, before every action and before an
approved request runs.

```yaml
widgets:
  alerts:
    source: { op: listTeamAlerts, params: [teamId] }
    requires: { permission: alerts:read }
    access:
      # A parameter that names the organisation: Cordon fills in the person's own and refuses any other,
      # before your API is called.
      params: { teamId: tenant }
      # A field each record carries: records that don't match are dropped from a list and refused for an
      # action. A missing field never matches.
      match: [{ field: team_id, is: tenant }]
      # Your policy engine decides each record, with the record as the resource ({ type: alerts, id }).
      permission: alerts:open
```

`is` (and each `params` value) is `tenant`, `user`, or `attributes.<name>` (an attribute from the person's
token, such as `attributes.region`). Use any combination. `match` fields are read inside Cordon and never sent,
so they need no `withheld` entry; the contract check (`pnpm manifest:check`) fails if the API does not return
them.

When your API checks the person itself on every call, say so instead:

```yaml
    access: { enforcedBy: backend }
```

Cordon accepts that only where the API is told who asks: the per-call Cordon token (`auth: cordon-jwt`, the
person and tenant signed in it) or the identity headers (`x-tenant-id`, `x-user-id`; on by default for the
main API, `identity: true` for another API). An API reached with `cordon-jwt` needs no `access` at all, since
it gets the person in a signed token; rules there still add a second check.

## What happens without it

Cordon refuses to start, naming each widget, and the pre-flight check (`docker compose run --rm check`) fails
the same way. A manifest change in the console that would leave a widget open is refused too.
`CORDON_RECORD_ACCESS=warn` starts anyway and logs the list: for a first look at a single-tenant test system,
never for real data.

`pnpm manifest:generate` scopes a list asked for by a parameter named like an organisation (`teamId`,
`org_id`, `workspace`) to the person's own tenant, and lists every other widget for you to decide.

## Keeping test, demo and preview runs apart from production

Every Cordon process (proxy, MCP server, OAuth broker) knows where it runs: `CORDON_ENVIRONMENT`
(`production`, `staging`, `preview`, `development`, `test`, `demo`), or the host's own setting (Vercel's
`VERCEL_ENV`), and the self-contained demo is always `demo`. Unset everywhere, it is production.

Outside production it refuses to start while it holds a database or cache address on another machine
(`DATABASE_URL`, `POSTGRES_URL`, `PGHOST`, `REDIS_URL`…) or one of production's secrets (signing keys, client
and webhook secrets, API tokens). A database on the same machine or beside it in compose is the environment's
own. If a staging or preview environment has its own database and secrets (a database branch per preview, its
own keys), set `CORDON_ENVIRONMENT_ISOLATED=1` in that environment's settings only. It reads names and
addresses, and never prints a value.

CI checks the same of its own test job, and, given a `VERCEL_TOKEN` secret, that no hosted project shares a
secret or database setting between Production and Preview or Development (`scripts/check-isolation.ts`).
