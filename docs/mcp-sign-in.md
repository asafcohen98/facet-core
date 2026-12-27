# Per-employee sign-in for MCP clients

Each employee adds Cordon to their own MCP client (Claude, ChatGPT, or any client that follows the MCP
authorization spec) and signs in with their company account. Cordon then renders and acts as that
person, with their tenant and roles, and every screen they are shown is logged under their name.

## How it works

```
MCP client ──(1) /mcp, no token──────────────▶ Cordon MCP server ── 401 + resource_metadata
   │  (2) reads /.well-known/oauth-protected-resource/mcp → Cordon's authorization server
   │  (3) registers itself (dynamic client registration)
   │  (4) sends the person to /authorize (code flow, PKCE S256, resource = the MCP URL)
   ▼
Cordon OAuth broker ── consent screen ("Allow <client> to use Cordon as you?")
   │  (5) person signs in at the company IdP (Okta, Entra ID, Google…), Cordon gets their ID token
   │  (6) Cordon issues its own access token: audience = the MCP URL, 10 minutes, with tid, roles, email
   ▼
MCP client ──(7) /mcp + token──▶ Cordon MCP server
                                    │  checks the token (issuer, audience, signature)
                                    │  (8) exchanges it (RFC 8693) for a token whose audience is the proxy
                                    ▼
                                 Cordon proxy ── Render Gate / Action Gate as that person
```

- Company IdPs such as Okta and Entra ID do not let MCP clients register themselves. The broker does,
  and only the broker is registered at the company IdP, once.
- Cordon shows its own consent screen naming the client before sending anyone to the company IdP, so a
  client that registered a minute ago cannot ride on an existing IdP session (the confused-deputy case
  in the MCP security guidance).
- The token the MCP client holds is accepted only by the MCP server. The server never passes it on; the
  proxy accepts only tokens issued for it.
- Refresh tokens rotate on every use. Using one twice ends the whole sign-in.
- Roles come from the ID token at sign-in and are carried until the sign-in ends (8 hours by default).
  For changes that must apply at once, use a live policy provider (OPA or the webhook): the Action Gate
  asks it on every click.

## Setting it up

1. **At the company IdP**, register Cordon's broker as a confidential web application:
   redirect URI `https://<broker host>/callback`, scopes `openid profile email`, and a claim with the
   tenant (or set `CORDON_BROKER_FIXED_TENANT`) and one with the person's roles or groups.
2. **Run the broker** (`cordon-broker` image, or the Helm chart with `broker.enabled=true`):

   | Variable | Value |
   |---|---|
   | `CORDON_BROKER_ISSUER` | the broker's public URL, e.g. `https://auth.cordon.acme.example` |
   | `CORDON_BROKER_RESOURCES` | the MCP server's public URL, e.g. `https://mcp.cordon.acme.example/mcp` |
   | `CORDON_BROKER_UPSTREAM_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET` | the registration from step 1 |
   | `CORDON_BROKER_TENANT_CLAIM`, `_ROLES_CLAIM` | claim names in the ID token (default `tid`, `roles`) |
   | `CORDON_BROKER_EXCHANGE_CLIENT_ID`, `_SECRET`, `_AUDIENCE` | the MCP server's client for token exchange (secret of 32+ characters) and the proxy's audience |
   | `CORDON_BROKER_REDIRECT_HOSTS` | optional: only these client redirect hosts, e.g. `claude.ai,chatgpt.com` |
   | `CORDON_BROKER_SIGNING_KEY` | path of its Ed25519 key, without `.pem` |
   | `CORDON_BROKER_SESSION_HOURS` | optional: how long one sign-in lasts, refreshes included (default 8); then the person signs in at the IdP again, so a role taken away there takes effect |
   | `CORDON_BROKER_STORE` | `memory` (one broker instance) or `postgres` with `DATABASE_URL`, so any number of instances share clients, sign-ins, codes and refresh tokens |

3. **On the MCP server** set `CORDON_MCP_RESOURCE` (its public URL), `CORDON_MCP_AUTH_ISSUER` (the
   broker's URL), `CORDON_MCP_CLIENT_ID`, `CORDON_MCP_CLIENT_SECRET` and `CORDON_MCP_PROXY_AUDIENCE`.
4. **On the proxy** set `CORDON_BROKER_ISSUER` next to the company IdP settings
   (`CORDON_IDENTITY_PROVIDER=oidc`): it then accepts tokens from both.
5. **Each employee** adds the MCP URL as a connector in their client (in Claude: Settings → Connectors →
   Add custom connector) and signs in when asked.

## Not yet

- With `CORDON_BROKER_STORE=memory` the broker keeps sign-ins in progress and refresh tokens in memory: run one replica, or use `postgres`.
- The roles in a broker sign-in are read from the IdP when the person signs in, and stay until it ends (`CORDON_BROKER_SESSION_HOURS`). Keep permissions in the policy engine, which the Action Gate asks on every action, to make a change take effect at once.
- Clients that identify themselves with a metadata document URL instead of registering are not
  accepted yet; Claude and ChatGPT both register.
- Consent is asked at every sign-in; it is not remembered per client.
