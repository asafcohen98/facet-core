# Threat model

The attacker we design for first is a **prompt-injected or malicious agent** acting with a real user's
session, plus anyone who can read or write Cordon's own storage.

| Threat | Where it is stopped |
|---|---|
| Agent reads fields the user may not see | Render Gate redacts before the payload leaves; unknown fields never leave (fail closed). |
| Model leaks record data into its context | MCP tool results carry only `toModel` fields; the full payload reaches only the sandboxed app. |
| Agent calls a backend operation directly | No route forwards operations by name; the only path to an action is a capability token. |
| Forged, expired or replayed capability | EdDSA signature, 90 s lifetime, single-use `jti`. |
| Capability moved to another user, tenant or record | Token binds tenant, user, widget, action and record; input may not name a record. |
| Role downgraded or flag turned off after render | Action Gate re-resolves roles, permissions and flags from the adapters on every call. |
| Amount raised, or logic that needs history | Rules re-run on the fresh record and the real input; `delegate` rules ask the backend. |
| Self-approval, double execution, edited request | Approver role check, no self-approval, compare-and-set status, request hash signed by the proxy. |
| Audit entry edited after the fact | Per-tenant hash chain; Verify shows the first broken entry. |
| Agent-side UI tampering | The app has no network and no token; every action is decided server-side. |
| Policy, flag or identity service down or slow | Every provider has a 150 ms timeout and fails closed; the decision and the reason are logged. The Render Gate may reuse an answer for 15 s; the Action Gate never does. |
| Stale permission used for an action | The Action Gate always asks the policy and flag providers live (`bypassCache`), so a revocation takes effect on the next click. |
| Agent floods renders or actions | Per-caller limits (default 600 requests and 60 actions a minute, per instance), 429 with Retry-After; budgets per organisation and per person, counted after sign-in so nobody spends another organisation's (`CORDON_TENANT_ACTIONS_PER_MINUTE`, `CORDON_PERSON_ACTIONS_PER_MINUTE`, `CORDON_TENANT_RENDERS_PER_MINUTE`, `CORDON_TENANT_LIMITS`). |
| Signing key leaked or due for rotation | Keys carry an id; instances accept a list of public keys, so a key is replaced with no downtime (`docs/operations.md`). |
| Snapshots of what users saw kept too long or read from the database | Payloads sit beside the chain by hash: purge after `CORDON_SNAPSHOT_RETENTION_DAYS` without breaking verification, or encrypt them with `CORDON_SNAPSHOT_KEYS` (AES-256-GCM, bound to the hash). |
| Tokens or personal data in logs | Log lines carry only the method, route and status; authorization, cookies and signatures are redacted, no query strings, bodies or client addresses. |
| Malicious MCP client registers itself and rides on a person's company sign-in | Cordon's own consent screen names the client before the company IdP; redirect URIs must be https or loopback (optionally an allowlist); PKCE S256 required; codes single-use, 60 s. |
| MCP client's token replayed against the proxy, or a stolen refresh token | Tokens are audience-bound (MCP server only); the server exchanges, never forwards; refresh tokens rotate and a replay ends the sign-in. |
| Agent acting as the person does something the person can do but never meant (prompt injection) | An agent gets less than its person. Tokens that carry a delegation (`act`, which the OAuth broker sets on every MCP token) mark the principal as an agent: the model never sees capabilities, actions are buttons the person clicks, each action can be `agents: approval` (a person approves anything the rules allow) or `agents: never` (not offered, and blocked if tried), an agent cannot decide approvals, and the policy webhook receives `subject.agent` to narrow further. |
| Capability carried between the person's app and an agent | A capability rendered for an agent names that agent and works only for it; one rendered in the person's app never works through an agent. |
| The agent's model calls a widget-only tool (`facet_http`, `facet_payload`, `facet_refresh`, `facet_act`, `facet_version`) directly, if a host ignores "app only" | Refused. Each needs the open view's key, which Cordon puts in the widget tool result's `_meta`: the host hands that to the widget's page and keeps it out of the model's context. The key is random, belongs to one person and one widget, and closes after 30 minutes without use. A model would need a host that both offers app-only tools and leaks `_meta`. Even then it gets only what the person may see, every call is logged, and an action through `facet_http` still waits for a person's approval unless the manifest sets `lifted: allow` on it. |
| A lifted widget's code (or a dependency in it) leaks what the person sees, or injects instructions | The frame has no network (host CSP, plus Cordon's layer refusing any destination but the API it maps), and no credentials. It can still talk to the host: `widget:extract --check` fails a widget that sends a chat message, updates the model's context, asks for sampling or calls another tool, and flags links and downloads. |
| Agent hides behind the person's app in the log | The log's actor names the agent, and the surface comes from the token, not the `x-facet-surface` header. |
| Single use or approvals split across instances | With `FACET_STORE=postgres` (or Redis for capabilities) every instance shares them. In memory, Integrations shows a warning: safe with one instance only. |
| Data leaves the company's network through Cordon itself | No telemetry, update checks or vendor calls: Cordon calls only the addresses in its settings, which the pre-flight check lists. A test fails the build if installed code gains an address of its own or a telemetry SDK. The console's CSP lets the page call only the proxy and the IdP. |
| A role taken away in the IdP lives on through an MCP client's refreshes | One sign-in through the broker lasts a fixed time (`CORDON_BROKER_SESSION_HOURS`, default 8), refreshes included; then the person signs in at the IdP again. The Action Gate still asks the policy engine live on every action. |
| A company install left on the demo sign-in by a missed setting | With `FACET_DEMO=0` the proxy refuses to start until sign-in is the company's own. |
| Forged policy webhook or flag answer | Calls to company services are signed (HMAC `x-cordon-signature`) or carry a bearer token; answers must be 200, JSON and under 64 KB, and redirects are refused. |

Not covered yet: limits shared across instances (each instance counts on its own, so the
effective limit grows with the number of replicas), signing keys held in a KMS or
HSM, roles inside a broker sign-in refreshed before it ends (they are read at sign-in), images that
run TypeScript through tsx with their dev dependencies (larger than a compiled build), and an
independent security review or penetration test.
