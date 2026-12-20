# Threat model (POC)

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

Out of scope for the POC: durable stores (Postgres / Redis), key rotation, OIDC against a real IdP,
push revocation of open screens, rate limiting per user.
