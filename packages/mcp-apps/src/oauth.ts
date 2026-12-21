// MCP authorization (the spec's OAuth 2.1 profile) for the MCP server. Each employee's MCP client
// (Claude, ChatGPT, any host) finds Cordon's authorization server from this server's protected-resource
// metadata (RFC 9728), signs the person in through the company's IdP, and calls /mcp with a token issued
// for this server only. The server checks that token, then exchanges it (RFC 8693) for a short-lived
// token meant for the proxy: the person's own token never travels further than this server.
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export const OAUTH_SCOPE = 'cordon';

export interface McpOAuthOptions {
  /** This MCP endpoint's public URL, e.g. https://mcp.acme.example/mcp: the audience of its tokens. */
  readonly resource: string;
  /** Cordon's authorization server (the broker's issuer). */
  readonly issuer: string;
  /** Defaults to `<issuer>/jwks`. */
  readonly jwksUrl?: string;
  /** Defaults to `<issuer>/token`. */
  readonly tokenUrl?: string;
  /** This server's own client at the broker, for the exchange. */
  readonly clientId: string;
  readonly clientSecret: string;
  /** The proxy's audience. */
  readonly proxyAudience: string;
  readonly fetch?: typeof fetch;
  readonly clock?: () => number;
}

export interface McpOAuth {
  readonly resource: string;
  readonly issuer: string;
  /** The URL of this server's protected-resource metadata. */
  readonly metadataUrl: string;
  readonly metadata: Record<string, unknown>;
  /** The person's token checked and traded for a proxy token; undefined when the token is not valid here. */
  proxyTokenFor(token: string): Promise<string | undefined>;
}

export function createMcpOAuth(o: McpOAuthOptions): McpOAuth {
  const issuer = o.issuer.replace(/\/$/, '');
  const resource = new URL(o.resource);
  const now = o.clock ?? Date.now;
  const doFetch = o.fetch ?? fetch;
  const jwks = createRemoteJWKSet(new URL(o.jwksUrl ?? `${issuer}/jwks`), { cooldownDuration: 30_000, timeoutDuration: 3000 });
  const cache = new Map<string, { token: string; until: number }>();
  const path = resource.pathname === '/' ? '' : resource.pathname;
  return {
    resource: resource.toString(),
    issuer,
    metadataUrl: `${resource.origin}/.well-known/oauth-protected-resource${path}`,
    metadata: {
      resource: resource.toString(),
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [OAUTH_SCOPE],
      resource_name: 'Cordon',
    },
    async proxyTokenFor(token) {
      let exp: number;
      try {
        const { payload } = await jwtVerify(token, jwks, { issuer, audience: resource.toString(), algorithms: ['EdDSA'], clockTolerance: 30, requiredClaims: ['sub', 'exp', 'tid'] });
        exp = payload.exp ?? 0;
      } catch {
        return undefined;
      }
      const key = createHash('sha256').update(token).digest('base64url');
      const hit = cache.get(key);
      if (hit !== undefined && hit.until > now()) return hit.token;
      for (const [k, v] of cache) if (v.until <= now()) cache.delete(k);
      const res = await doFetch(o.tokenUrl ?? `${issuer}/token`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64')}` },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', audience: o.proxyAudience }),
      });
      if (!res.ok) return undefined;
      const b = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
      if (typeof b.access_token !== 'string') return undefined;
      const ttl = typeof b.expires_in === 'number' ? b.expires_in : 60;
      cache.set(key, { token: b.access_token, until: Math.min(now() + (ttl - 30) * 1000, exp * 1000 - 30_000) });
      return b.access_token;
    },
  };
}
