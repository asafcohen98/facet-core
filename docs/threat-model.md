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
| Agent floods renders or actions | Per-caller limits (default 600 requests and 60 actions a minute, per instance), 429 with Retry-After. |
| Signing key leaked or due for rotation | Keys carry an id; instances accept a list of public keys, so a key is replaced with no downtime (`docs/operations.md`). |
| Snapshots of what users saw kept too long or read from the database | Payloads sit beside the chain by hash: purge after `CORDON_SNAPSHOT_RETENTION_DAYS` without breaking verification, or encrypt them with `CORDON_SNAPSHOT_KEYS` (AES-256-GCM, bound to the hash). |
| Tokens or personal data in logs | Log lines carry only the method, route and status; authorization, cookies and signatures are redacted, no query strings, bodies or client addresses. |
| Malicious MCP client registers itself and rides on a person's company sign-in | Cordon's own consent screen names the client before the company IdP; redirect URIs must be https or loopback (optionally an allowlist); PKCE S256 required; codes single-use, 60 s. |
| MCP client's token replayed against the proxy, or a stolen refresh token | Tokens are audience-bound (MCP server only); the server exchanges, never forwards; refresh tokens rotate and a replay ends the sign-in. |
| Forged policy webhook or flag answer | Calls to company services are signed (HMAC `x-cordon-signature`) or carry a bearer token; answers must be 200, JSON and under 64 KB, and redirects are refused. |

Not covered yet: rate limits shared across instances (each instance counts on its own, so the
effective limit grows with the number of replicas), per-tenant quotas, signing keys held in a KMS or
HSM, a shared store for the OAuth broker (one replica today), and an independent security review.
