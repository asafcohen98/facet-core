// Acme's sign-in: a small OpenID Connect provider, standing in for the Okta or Entra ID a real company
// would have. Authorization code with PKCE (S256) for the portal and the Cordon console, and a password
// grant for one test client (scripts and checks). It keeps nothing between requests: the signing key comes
// from the environment and a code is itself a short-lived signed token, so any number of instances (or a
// serverless function that sleeps) issue and accept the same tokens.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { exportJWK, generateKeyPair, importJWK, jwtVerify, SignJWT, type JWK } from 'jose';

export interface AcmePerson {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly title: string;
  readonly roles: readonly string[];
  /** The company the person works for: Acme itself, or one of Acme Billing's customers. */
  readonly tenant: string;
}

/** Acme runs Acme Billing and Cordon; Northwind Traders and Globex are two of its customers, each with its own people. */
export const ACME_PEOPLE: readonly AcmePerson[] = [
  { id: 'u-ada', email: 'ada@acme.example', name: 'Ada Brooks', title: 'Acme, platform admin', roles: ['cordon_admin'], tenant: 'acme' },
  { id: 'u-lin', email: 'lin@acme.example', name: 'Lin Ortega', title: 'Acme, security admin', roles: ['cordon_admin'], tenant: 'acme' },
  { id: 'u-fiona', email: 'fiona@northwind.example', name: 'Fiona Park', title: 'Northwind Traders, finance manager', roles: ['finance_manager'], tenant: 'northwind' },
  { id: 'u-sam', email: 'sam@northwind.example', name: 'Sam Reyes', title: 'Northwind Traders, support', roles: ['support'], tenant: 'northwind' },
  { id: 'u-vera', email: 'vera@northwind.example', name: 'Vera Diaz', title: 'Northwind Traders, sales (read only)', roles: ['viewer'], tenant: 'northwind' },
  { id: 'u-kate', email: 'kate@globex.example', name: 'Kate Moreno', title: 'Globex, finance manager', roles: ['finance_manager'], tenant: 'globex' },
  { id: 'u-kai', email: 'kai@globex.example', name: 'Kai Tanaka', title: 'Globex, support', roles: ['support'], tenant: 'globex' },
];

export interface IdpClient {
  readonly clientId: string;
  /** Exact redirect URIs. Their origins may also call the token endpoint from a browser. */
  readonly redirects: readonly string[];
  /** A test client that may exchange a password directly (never the portal or the console). */
  readonly passwordGrant?: boolean;
  /** A confidential client (Cordon's OAuth broker): the token endpoint then requires this secret too. */
  readonly secret?: string;
}

export interface IdpOptions {
  /** The issuer, e.g. https://acme.example.com/idp. Routes are served under its path. */
  readonly issuer: string;
  /** RS256 private key as a JWK; generated at start when absent (one instance only, for local use). */
  readonly privateJwk?: JWK;
  /** The one password every demo person signs in with. */
  readonly password: string;
  readonly clients: readonly IdpClient[];
  /** The audience of access tokens: the Cordon proxy. */
  readonly audience?: string;
  readonly people?: readonly AcmePerson[];
  readonly now?: () => number;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
const sameText = (a: string, b: string) => {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
};
const CODE_AUDIENCE = 'acme-idp:code';

export async function registerIdp(app: FastifyInstance, o: IdpOptions): Promise<{ jwks: { keys: JWK[] } }> {
  const issuer = o.issuer.replace(/\/$/, '');
  const base = new URL(issuer).pathname.replace(/\/$/, '');
  const audience = o.audience ?? 'cordon';
  const people = o.people ?? ACME_PEOPLE;
  const now = o.now ?? Date.now;
  const priv: JWK = o.privateJwk ?? (await exportJWK((await generateKeyPair('RS256', { extractable: true })).privateKey));
  const kid = priv.kid ?? 'acme-1';
  const privateKey = await importJWK({ ...priv, alg: 'RS256' }, 'RS256');
  const { d: _d, p: _p, q: _q, dp: _dp, dq: _dq, qi: _qi, ...publicPart } = priv;
  const publicJwk: JWK = { ...publicPart, kid, alg: 'RS256', use: 'sig' };
  const publicKey = await importJWK(publicJwk, 'RS256');
  const clientOf = (id: unknown) => o.clients.find((c) => c.clientId === id);
  const origins = new Set(o.clients.flatMap((c) => c.redirects.map((r) => new URL(r).origin)));
  const iat = () => Math.floor(now() / 1000);

  const cors = (origin: string | undefined, reply: FastifyReply) => {
    if (origin !== undefined && origins.has(origin)) reply.header('access-control-allow-origin', origin).header('vary', 'origin');
  };
  const sign = (claims: Record<string, unknown>, sub: string, aud: string, ttl: number) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' }).setIssuer(issuer).setSubject(sub).setAudience(aud).setIssuedAt(iat()).setExpirationTime(iat() + ttl).sign(privateKey);

  async function tokensFor(p: AcmePerson, clientId: string, nonce: string | undefined) {
    const claims = { email: p.email, name: p.name, roles: [...p.roles], tid: p.tenant };
    return {
      access_token: await sign(claims, p.id, audience, 900),
      id_token: await sign({ ...claims, ...(nonce === undefined ? {} : { nonce }) }, p.id, clientId, 900),
      token_type: 'Bearer',
      expires_in: 900,
      scope: 'openid profile email',
    };
  }

  const page = (q: Record<string, string>, error?: string) => {
    const hidden = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'nonce'].map((k) => `<input type="hidden" name="${k}" value="${esc(q[k] ?? '')}">`).join('');
    const list = people.map((p) => `<li><button type="button" data-email="${esc(p.email)}"><span>${esc(p.name)}</span><small>${esc(p.title)} · ${esc(p.email)}</small></button></li>`).join('');
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to Acme</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f1ec;color:#1d1b18;font:15px/1.45 ui-sans-serif,system-ui,sans-serif}
main{width:min(420px,92vw);background:#fff;border:1px solid #e4ded4;border-radius:10px;padding:28px}
h1{font-size:20px;margin:0 0 4px}p{margin:0 0 18px;color:#6b645a}label{display:block;font-size:13px;margin:12px 0 4px;color:#4a443b}
input[type=email],input[type=password]{width:100%;padding:10px;border:1px solid #d6cfc3;border-radius:6px;font:inherit}
.go{margin-top:18px;width:100%;padding:11px;border:0;border-radius:6px;background:#1f3d2b;color:#fff;font:600 15px system-ui;cursor:pointer}
.err{background:#fbe9e7;color:#8a2a1c;padding:8px 10px;border-radius:6px;margin-bottom:8px}
details{margin-top:20px;border-top:1px solid #eee;padding-top:12px}summary{cursor:pointer;color:#6b645a;font-size:13px}
ul{list-style:none;padding:0;margin:10px 0 0;display:grid;gap:6px}li button{width:100%;text-align:left;background:#faf8f4;border:1px solid #ebe5da;border-radius:6px;padding:8px 10px;cursor:pointer;font:inherit}
li small{display:block;color:#7a7368;font-size:12px}.brand{display:flex;gap:8px;align-items:center;font-weight:700;margin-bottom:18px}.mark{width:26px;height:26px;border-radius:6px;background:#1f3d2b;color:#fff;display:grid;place-items:center}
</style>
<main><div class="brand"><span class="mark">A</span>Acme Billing</div><h1>Sign in</h1><p>Use your work account.</p>
${error === undefined ? '' : `<div class="err" role="alert">${esc(error)}</div>`}
<form method="post" action="${esc(base)}/authorize">${hidden}
<label for="email">Work email</label><input id="email" name="email" type="email" autocomplete="username" required value="${esc(q.email ?? '')}">
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button class="go" type="submit">Sign in</button></form>
<details><summary>Demo accounts (Acme, Northwind and Globex are fictional)</summary><ul>${list}</ul></details></main>
<script>document.querySelectorAll('[data-email]').forEach(b=>b.addEventListener('click',()=>{document.getElementById('email').value=b.dataset.email;document.getElementById('password').focus()}))</script></html>`;
  };

  // Forms: application/x-www-form-urlencoded, read as a string (Fastify parses JSON only).
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16_384 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });

  app.get(`${base}/.well-known/openid-configuration`, async (_req, reply) => reply.header('access-control-allow-origin', '*').send({
    issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
    userinfo_endpoint: `${issuer}/userinfo`, end_session_endpoint: `${issuer}/logout`,
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'password'], code_challenge_methods_supported: ['S256'],
    subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], scopes_supported: ['openid', 'profile', 'email'],
    token_endpoint_auth_methods_supported: ['none'], claims_supported: ['sub', 'email', 'name', 'roles', 'tid'],
  }));
  app.get(`${base}/jwks`, async (_req, reply) => reply.header('access-control-allow-origin', '*').header('cache-control', 'public, max-age=300').send({ keys: [publicJwk] }));

  app.get<{ Querystring: Record<string, string> }>(`${base}/authorize`, async (req, reply) => {
    const q = req.query;
    const client = clientOf(q.client_id);
    if (client === undefined || !client.redirects.includes(q.redirect_uri ?? '') || q.response_type !== 'code' || q.code_challenge_method !== 'S256' || (q.code_challenge ?? '') === '') {
      return reply.code(400).type('text/plain; charset=utf-8').send('This sign-in link is not valid for Acme.');
    }
    return reply.header('cache-control', 'no-store').header('x-frame-options', 'DENY').type('text/html; charset=utf-8').send(page(q));
  });

  app.post<{ Body: Record<string, string> }>(`${base}/authorize`, async (req, reply) => {
    const f = req.body ?? {};
    const client = clientOf(f.client_id);
    if (client === undefined || !client.redirects.includes(f.redirect_uri ?? '') || (f.code_challenge ?? '') === '') {
      return reply.code(400).type('text/plain; charset=utf-8').send('This sign-in link is not valid for Acme.');
    }
    const person = people.find((p) => p.email === (f.email ?? '').trim().toLowerCase());
    if (person === undefined || !sameText(f.password ?? '', o.password)) {
      return reply.code(401).header('x-frame-options', 'DENY').type('text/html; charset=utf-8').send(page(f, 'That email and password do not match an account.'));
    }
    const code = await new SignJWT({ typ: 'code', cid: client.clientId, ru: f.redirect_uri, ch: f.code_challenge, ...(f.nonce === undefined || f.nonce === '' ? {} : { nonce: f.nonce }) })
      .setProtectedHeader({ alg: 'RS256', kid }).setIssuer(issuer).setSubject(person.id).setAudience(CODE_AUDIENCE).setIssuedAt(iat()).setExpirationTime(iat() + 60).sign(privateKey);
    const to = new URL(f.redirect_uri ?? '');
    to.searchParams.set('code', code);
    to.searchParams.set('state', f.state ?? '');
    return reply.code(302).header('location', to.toString()).send();
  });

  app.options(`${base}/token`, async (req, reply) => {
    cors(req.headers.origin, reply);
    return reply.header('access-control-allow-methods', 'POST').header('access-control-allow-headers', 'content-type').code(204).send();
  });
  app.post<{ Body: Record<string, string> }>(`${base}/token`, async (req, reply) => {
    cors(req.headers.origin, reply);
    reply.header('cache-control', 'no-store');
    const f = req.body ?? {};
    const client = clientOf(f.client_id);
    if (client === undefined) return reply.code(401).send({ error: 'invalid_client' });
    if (client.secret !== undefined) {
      const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '');
      const given = basic === null ? f.client_secret : decodeURIComponent(Buffer.from(basic[1] ?? '', 'base64').toString('utf8').split(':').slice(1).join(':'));
      if (given === undefined || !sameText(given, client.secret)) return reply.code(401).send({ error: 'invalid_client' });
    }
    if (f.grant_type === 'password') {
      const person = people.find((p) => p.email === (f.username ?? '').trim().toLowerCase());
      if (client.passwordGrant !== true || person === undefined || !sameText(f.password ?? '', o.password)) return reply.code(400).send({ error: 'invalid_grant' });
      return tokensFor(person, client.clientId, undefined);
    }
    if (f.grant_type !== 'authorization_code') return reply.code(400).send({ error: 'unsupported_grant_type' });
    try {
      const { payload } = await jwtVerify(f.code ?? '', publicKey, { issuer, audience: CODE_AUDIENCE, algorithms: ['RS256'], currentDate: new Date(now()) });
      const challenge = createHash('sha256').update(f.code_verifier ?? '').digest('base64url');
      const person = people.find((p) => p.id === payload.sub);
      if (payload.typ !== 'code' || payload.cid !== client.clientId || payload.ru !== f.redirect_uri || payload.ch !== challenge || person === undefined) throw new Error('mismatch');
      return await tokensFor(person, client.clientId, typeof payload.nonce === 'string' ? payload.nonce : undefined);
    } catch {
      return reply.code(400).send({ error: 'invalid_grant' });
    }
  });

  app.get(`${base}/userinfo`, async (req, reply) => {
    cors(req.headers.origin, reply);
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    try {
      const { payload } = await jwtVerify(m?.[1] ?? '', publicKey, { issuer, audience, algorithms: ['RS256'], currentDate: new Date(now()) });
      return { sub: payload.sub, email: payload.email, name: payload.name };
    } catch {
      return reply.code(401).send({ error: 'invalid_token' });
    }
  });

  app.get<{ Querystring: { post_logout_redirect_uri?: string } }>(`${base}/logout`, async (req, reply) => {
    const back = req.query.post_logout_redirect_uri ?? '';
    const ok = o.clients.some((c) => c.redirects.includes(back));
    return ok ? reply.code(302).header('location', back).send() : reply.type('text/plain; charset=utf-8').send('You are signed out of Acme.');
  });

  return { jwks: { keys: [publicJwk] } };
}
