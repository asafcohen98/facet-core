# Upstreams

The APIs Facet sits in front of, with the facts the gateway depends on: versions, auth, rate limits
and where each number comes from. The registry in `packages/gateway/src/upstream/registry.ts` holds
the same values; a test keeps every entry pointing at a spec stored in `specs/`.

Wazuh and DefectDojo are real open-source products, run locally from their public images and named
here factually. Facet has no partnership with either project.

| Upstream | Version | Spec | Auth | Facet's limit | Basis | Shared by |
|---|---|---|---|---|---|---|
| Halvard Security (fictional) | 1.0 | `specs/halvard.json` (OpenAPI 3.1, generated) | `Bearer` API key per org | 600 / min | published (spec `info.description`) | each credential |
| Wazuh server API | 5.0.0 | `specs/wazuh-5.0.0.yaml` (OpenAPI 3.0.0, published) → `.json` | Basic login → JWT, 900 s | 300 / min | published (default `access.max_request_per_minute`) | **every client behind one IP address** |
| DefectDojo API v2 | 3.6.100 | `specs/defectdojo-3.6.100.json` (OpenAPI 3.0.3, served by the app) | `Token <key>` | 500 / min, 4 in flight | **measured** (no API throttling exists) | the whole server |

The gateway's limiter enforces 90 % of each limit (a 10 % margin for clock skew and other clients of
the same upstream) over a sliding 60 s window, queues callers in FIFO order, and rejects with
`UpstreamBusyError` once 1,000 callers are waiting (backpressure instead of unbounded memory).

## Wazuh 5.0.0

**Run:** `docker compose --profile real up -d`, then `pnpm --filter @facet-app/real-targets seed:wazuh`.
Images `wazuh/wazuh-manager:5.0.0` and `wazuh/wazuh-agent:5.0.0` (the latest release; there is no 5.1).

**What runs.** The manager alone, with its server API on `https://127.0.0.1:55000`. The Wazuh indexer
and dashboard are not started: the server API does not need them, and they would triple the memory.
A one-shot `wazuh-init` container generates the API passwords (with the image's own password policy
script), a local CA, and the API and agent-communication certificates into a volume.

**Consequence of running without the indexer.** In Wazuh 5.0 alerts, vulnerabilities, and the
inventory (syscollector, SCA, FIM) live in the indexer, not in the server API. The server API serves
agents, groups, agent summaries, enrollment tokens, and manager/cluster administration: 76 paths,
100 operations. So with Wazuh, Facet's demo elements are about **fleet management** (an agent table,
an agent status summary, group membership) and its write actions (restart or reload an agent, assign
a group, delete an agent, mint an enrollment token). Alerts come from Halvard and findings from
DefectDojo.

**No containment action.** Wazuh 5.0 has no `/active-response` endpoint, so there is no "isolate host"
equivalent in its API. The destructive verbs it does have are `DELETE /agents` and agent restart.

**Auth.** `POST /security/user/authenticate?raw=true` with HTTP Basic returns a JWT valid for 900 s
(`auth_token_exp_timeout`). User `wazuh` is the built-in administrator. The gateway (M3) will log in
per upstream credential and refresh before expiry; the password stays in the KMS-encrypted store.

**TLS.** The API serves a certificate from the local CA. Facet pins that CA (`WAZUH_CA_FILE`); it never
disables verification.

**Rate limit, from the source** (wazuh/wazuh `v5.0.0`, `api/api/configuration.py` and
`api/api/middlewares.py`):
- `access.max_request_per_minute`: 300 by default. Counted **per client address** in a fixed 60 s
  window that starts at the client's first request. Over the limit, every request gets `429` until
  the window ends.
- `access.max_unauthenticated_request_per_minute`: 10 (failed or unauthenticated requests).
- `access.max_login_attempts`: 50, then the address is blocked for `block_time` = 300 s.

Because Wazuh counts by source address, **every tenant behind one Facet gateway egress address
shares one budget of 300 per minute**. The registry models this as `scope: 'per-client-ip'`. In M3
the limiter state moves to Redis so that horizontally scaled gateway replicas behind one NAT share
the budget too; until then one process holds it.

**Evidence** (`pnpm --filter @facet-app/real-targets evidence:wazuh-rate-limit`, result in
`apps/real-targets/evidence/wazuh-rate-limit.json`, 2026-12-17, 20 concurrent clients):

| Run | Requests | 200 | 429 | Wall time |
|---|---|---|---|---|
| No limiter (what many embeds do on their own) | 400 | 299 | **101** | 1.8 s |
| Through Facet's limiter (270 / min effective) | 400 | 400 | **0** | 60.8 s |

The 299 successes plus the login request make exactly the 300 Wazuh allows per window. With the
limiter, the first 270 requests go out at once and the rest wait for the sliding window to move. The
unit property test (`limiter.test.ts`) proves the same bound for 1,000 embeds × 10 requests: no
60 s window ever sees more than the limit.

**Quirks found while setting it up.**
- The published spec is **not valid YAML 1.2**: multi-line double-quoted strings continue at their
  key's indentation, and strict parsers (`yaml`, `js-yaml` 5) reject the file with 121 errors. PyYAML,
  which Wazuh's own API server uses, accepts it. We keep the YAML verbatim and derive
  `specs/wazuh-5.0.0.json` with PyYAML (`apps/real-targets/scripts/wazuh-spec-to-json.py`, timestamps
  kept as strings); a test checks the JSON names the YAML's SHA-256. The spec parser (M2) reads JSON
  and should report, not silently repair, invalid YAML from a vendor.
- A missing agent is `200` with `error: 1` and the id in `failed_items`, not `404`. Facet must read
  Wazuh's envelope, not only the HTTP status.
- The image reports `api_version 5.0.0` but `revision rc3`, and its license link points at the
  `v5.0.0-rc3` tag. The spec we store is from the `v5.0.0` tag.
- The manager sets `nofile` to 655360 in the upstream compose; many hosts cap the hard limit lower
  (20,000 in our CI sandbox). Ours defaults to 65,536 and reads `WAZUH_NOFILE`.
- The manager refuses to start unless its CA directory is `0700` and every certificate file is
  `0640` or stricter, owned by its group (101).
- Agents enroll with a token minted through the API (`POST /agents/enrollment-tokens`), passed in
  `WAZUH_ENROLLMENT_TOKEN`. The seed script mints one with a 15 minute lifetime and as many uses as
  agents it enrolls, and passes it to compose through the environment of that one command.

**Seed** (fictional, Acme Bank): 22 agents in 4 groups. Two are real agent containers
(`acme-ws-0142`, `acme-db-07`, status `active`); 20 are registered through the API only and show as
`never_connected`, which is what a provisioned but not yet deployed host looks like.

## DefectDojo 3.6.100

**Run:** `docker compose --profile real up -d`, then `pnpm --filter @facet-app/real-targets seed:defectdojo`.
API and UI on `http://127.0.0.1:8080`.

**What runs.** The same seven services as DefectDojo's own compose file (nginx, uwsgi, celery beat,
celery worker, initializer, Postgres 18.6, Valkey 9.1), renamed with a `dd-` prefix so they cannot
collide with Facet's own Postgres and Redis. Two deliberate differences from DefectDojo's compose:
- **Images from Docker Hub** (`defectdojo/defectdojo-django:3.6.100`, `defectdojo-nginx:3.6.100`).
  DefectDojo's compose defaults to its own registry, which logs every pull (time, image, client, IP)
  for up to 13 months.
- **Generated secrets.** DefectDojo's compose ships fixed defaults for `DD_SECRET_KEY`,
  `DD_CREDENTIAL_AES_256_KEY` and the database password. A one-shot `dd-init` container generates
  them, plus the admin password, into a volume; the services read them through DefectDojo's own
  `DD_*_FILE` support. The admin password is never printed.

**Auth.** `POST /api/v2/api-token-auth/` returns a long-lived API token; requests send
`Authorization: Token <key>`.

**Schema.** `GET /api/v2/oa3/schema/?format=json`: OpenAPI 3.0.3, 190 paths, 371 operations, 844 KB.
Stored as served.

**Rate limit: none published.** DefectDojo throttles only logins (`DD_RATE_LIMITER_RATE`, 5 per
minute, not blocking by default). With no limit to match, Facet's limit protects the server from
being overwhelmed by many embeds, so it comes from a measurement
(`pnpm --filter @facet-app/real-targets measure:defectdojo`, `GET /api/v2/findings/?limit=25`,
10 s per step, 4 vCPU host, 2026-12-17):

| Concurrent clients | Requests / s | p50 ms | p95 ms | Errors |
|---|---|---|---|---|
| 1 | 5.9 | 131 | 328 | 0 |
| 2 | 12.9 | 141 | 318 | 0 |
| 4 | 17.3 | 189 | 545 | 0 |
| 8 | 23.5 | 316 | 667 | 0 |
| 16 | 25.2 | 603 | 1,138 | 0 |
| 32 | 29.4 | 1,107 | 1,751 | 0 |

Throughput keeps rising past 4 clients, but latency doubles and then grows linearly: requests queue in
uwsgi. Sustainable: about 17 per second with p95 within 2× of a single client. Facet takes half of
that, **500 per minute**, and at most **4 requests in flight** (the point where p95 starts to climb).
A vendor deploying Facet against their own DefectDojo should re-run the measurement; the limit is a
per-deployment setting from M3 on.

**Other facts the mapper (M4) and gateway need.**
- Unknown query parameters are rejected with `400` (`DD_API_UNKNOWN_QUERY_PARAMS=enforce`).
- Lists use `{count, next, previous, results}` with `limit`/`offset`.
- Severities: `Critical`, `High`, `Medium`, `Low`, `Info`.
- Imported finding titles are title-cased on the way in ("Stored XSS <img Src=x Onerror=…> in Payee
  Nickname"): what the scanner wrote is not what the API returns.

**Seed** (fictional, Acme Bank): product type "Acme Bank Digital", products "Acme Bank Online Banking"
(20 findings) and "Acme Bank Mobile API" (13), one engagement each, imported through
`POST /api/v2/import-scan/` in DefectDojo's Generic Findings Import format, so the data takes the same
path as a real scanner upload. Two findings carry hostile text on purpose: HTML in a title and a
prompt-injection sentence in a description (`HOSTILE_FINDING_IDS`), so every Facet surface can prove
it renders them as text (principle 5).

## Recordings for CI

CI does not run Wazuh or DefectDojo (too heavy, and their state is not reproducible enough for CI).
`pnpm --filter @facet-app/real-targets record` stores sanitized read responses from the seeded tools
in `specs/recordings/{wazuh,defectdojo}/`, which M2's tests use. The data is the fictional seed; the
script refuses to write a file containing the session's token or either password.
