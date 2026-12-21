// A test OpenID Connect provider standing in for a company's Okta or Entra ID, for the admin console's
// sign-in in end-to-end tests and local demos. Authorization code with PKCE (S256) only; the sign-in page
// lists fictional people to pick from. Never for production: it has no passwords.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export interface TestIdpClient {
  readonly clientId: string;
  /** Set for a confidential client (Cordon's OAuth broker): the token request must carry it. */
  readonly secret?: string;
  readonly redirects: readonly string[];
}
export interface TestIdpOptions {
  readonly issuer: string;
  readonly clients: readonly TestIdpClient[];
  /** The proxy's audience: access tokens are issued for it. */
  readonly audience?: string;
}

const PEOPLE = [
  { sub: 'fiona@orbitly', name: 'Fiona Park', email: 'fiona@orbitly.example', tid: 'orbitly', roles: ['finance_manager'], title: 'Finance manager, Orbitly' },
  { sub: 'ada@cordon-ops', name: 'Ada Brooks', email: 'ada@cordon-ops.example', tid: 'cordon-ops', roles: ['manifest_admin'], title: 'Platform admin' },
  { sub: 'lin@cordon-ops', name: 'Lin Ortega', email: 'lin@cordon-ops.example', tid: 'cordon-ops', roles: ['manifest_admin'], title: 'Security admin' },
  { sub: 'sam@orbitly', name: 'Sam Reyes', email: 'sam@orbitly.example', tid: 'orbitly', roles: ['support'], title: 'Support, Orbitly' },
] as const;

export const TEST_IDP_PEOPLE = PEOPLE;

/** The IdP as an HTTP server, not yet listening. */
export async function createTestIdp(o: TestIdpOptions): Promise<Server> {
const ISSUER = o.issuer.replace(/\/$/, '');
const AUDIENCE = o.audience ?? 'cordon';
const clientOf = (id: string | null) => o.clients.find((c) => c.clientId === id);
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'test-idp-1', alg: 'RS256', use: 'sig' };
const codes = new Map<string, { sub: string; challenge: string; redirect: string; clientId: string; nonce?: string; expires: number }>();

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
const send = (res: ServerResponse, status: number, body: string, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
  res.end(body);
};
const readForm = async (req: IncomingMessage) => {
  let body = '';
  for await (const chunk of req) body += String(chunk);
  return new URLSearchParams(body.slice(0, 16_384));
};

async function tokens(sub: string, clientId: string, nonce: string | undefined) {
  const p = PEOPLE.find((x) => x.sub === sub);
  if (p === undefined) throw new Error('unknown person');
  const base = { name: p.name, email: p.email, tid: p.tid, roles: [...p.roles] };
  const sign = (claims: Record<string, unknown>, aud: string) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(ISSUER).setSubject(p.sub).setAudience(aud).setIssuedAt().setExpirationTime('15m').sign(privateKey);
  return {
    access_token: await sign(base, AUDIENCE),
    id_token: await sign({ ...base, ...(nonce === undefined ? {} : { nonce }) }, clientId),
    token_type: 'Bearer',
    expires_in: 900,
    scope: 'openid profile email',
  };
}

return createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', ISSUER);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, authorization' });
      res.end();
      return;
    }
    if (url.pathname === '/.well-known/openid-configuration') {
      send(res, 200, JSON.stringify({
        issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks`,
        end_session_endpoint: `${ISSUER}/logout`, userinfo_endpoint: `${ISSUER}/userinfo`, response_types_supported: ['code'], grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'profile', 'email'], token_endpoint_auth_methods_supported: ['none'],
      }));
      return;
    }
    if (url.pathname === '/jwks') return send(res, 200, JSON.stringify({ keys: [jwk] }));
    if (url.pathname === '/healthz') return send(res, 200, '{"ok":true}');
    if (url.pathname === '/authorize' && req.method === 'GET') {
      const q = url.searchParams;
      const client = clientOf(q.get('client_id'));
      if (client === undefined || !client.redirects.includes(q.get('redirect_uri') ?? '') || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || (q.get('code_challenge') ?? '') === '') {
        return send(res, 400, 'invalid authorization request', 'text/plain; charset=utf-8');
      }
      const hidden = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'nonce'].map((k) => `<input type="hidden" name="${k}" value="${esc(q.get(k) ?? '')}">`).join('');
      const buttons = PEOPLE.map((p) => `<button name="sub" value="${esc(p.sub)}">${esc(p.name)} <small>${esc(p.title)}</small></button>`).join('');
      return send(res, 200, `<!doctype html><meta charset="utf-8"><title>Acme sign-in (test IdP)</title>
<style>body{font:15px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0}form{display:grid;gap:8px;min-width:320px}button{padding:10px;text-align:left;background:#222;color:#eee;border:1px solid #444;border-radius:6px;cursor:pointer}small{color:#999;display:block}</style>
<form method="post" action="/authorize"><h1>Acme sign-in</h1><p>Test identity provider. Pick who you are.</p>${hidden}${buttons}</form>`, 'text/html; charset=utf-8');
    }
    if (url.pathname === '/authorize' && req.method === 'POST') {
      const f = await readForm(req);
      const redirect = f.get('redirect_uri') ?? '';
      const sub = f.get('sub') ?? '';
      // Tests post here directly without client_id; the console's client is the default.
      const client = clientOf(f.get('client_id')) ?? o.clients[0];
      if (client === undefined || !client.redirects.includes(redirect) || !PEOPLE.some((p) => p.sub === sub)) return send(res, 400, 'invalid sign-in', 'text/plain; charset=utf-8');
      const code = randomBytes(24).toString('base64url');
      const nonce = f.get('nonce');
      codes.set(code, { sub, challenge: f.get('code_challenge') ?? '', redirect, clientId: client.clientId, ...(nonce === null || nonce === '' ? {} : { nonce }), expires: Date.now() + 60_000 });
      const to = new URL(redirect);
      to.searchParams.set('code', code);
      to.searchParams.set('state', f.get('state') ?? '');
      res.writeHead(302, { location: to.toString() });
      res.end();
      return;
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const f = await readForm(req);
      const c = codes.get(f.get('code') ?? '');
      codes.delete(f.get('code') ?? '');
      const verifier = f.get('code_verifier') ?? '';
      const client = clientOf(f.get('client_id'));
      const ok = c !== undefined && client !== undefined && c.clientId === client.clientId && c.expires > Date.now() && f.get('grant_type') === 'authorization_code' && f.get('redirect_uri') === c.redirect
        && createHash('sha256').update(verifier).digest('base64url') === c.challenge && (client.secret === undefined || f.get('client_secret') === client.secret);
      if (!ok) return send(res, 400, JSON.stringify({ error: 'invalid_grant' }));
      return send(res, 200, JSON.stringify(await tokens(c.sub, client.clientId, c.nonce)));
    }
    if (url.pathname === '/logout') {
      const back = url.searchParams.get('post_logout_redirect_uri') ?? '';
      const origin = o.clients.flatMap((c) => c.redirects).find((r) => r === back);
      res.writeHead(origin === undefined ? 200 : 302, origin === undefined ? { 'content-type': 'text/plain' } : { location: origin });
      res.end(origin === undefined ? 'Signed out.' : '');
      return;
    }
    send(res, 404, '{"error":"not found"}');
  })().catch(() => send(res, 500, '{"error":"server_error"}'));
});
}
