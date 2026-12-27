// Cordon's OAuth authorization server for MCP clients (Claude, ChatGPT, any MCP host), per the MCP
// authorization spec: the client discovers it from the MCP server's protected-resource metadata,
// registers itself (dynamic client registration, which Okta and Entra ID do not offer), and runs
// authorization code with PKCE. The person signs in with the company's own IdP; Cordon never sees a
// password. Cordon then issues its own short-lived access token, bound to the MCP server (the
// `resource`), carrying who the person is and their tenant and roles from the IdP.
//
// The MCP server never forwards that token. It exchanges it here (RFC 8693) for a token whose audience
// is the proxy, so each hop gets a token meant for it.
//
// Because the person consents to a client that registered itself a moment ago, Cordon shows its own
// consent screen naming that client before sending anyone to the company IdP (the MCP spec's guard
// against confused-deputy attacks).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { createRemoteJWKSet, decodeJwt, importJWK, jwtVerify, SignJWT, type CryptoKey, type JWK, type JWTPayload } from 'jose';
import { createMemoryBrokerStore, type BrokerStore, type BrokerUser, type RegisteredClient } from './store';

export interface UpstreamIdp {
  /** The company IdP's issuer; its /.well-known/openid-configuration is read at start. */
  readonly issuer: string;
  /** Cordon's own (confidential) client at the company IdP. */
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scope?: string;
  readonly tenantClaim?: string;
  readonly rolesClaim?: string;
  readonly emailClaim?: string;
  readonly nameClaim?: string;
  /** Every person belongs to this tenant (one company per deployment). */
  readonly fixedTenant?: string;
}

export interface ExchangeClient {
  /** The MCP server's own client id and secret at this broker. */
  readonly clientId: string;
  readonly clientSecret: string;
  /** The only audience it may ask for: the proxy's. */
  readonly audience: string;
}

export interface SigningKey {
  readonly privateKey: CryptoKey;
  readonly publicJwk: JWK;
  readonly kid: string;
}

export interface BrokerOptions {
  /** This broker's public URL, without a trailing slash: the `iss` of every token it signs. */
  readonly issuer: string;
  /** MCP server URLs tokens may be issued for (the `resource` parameter, RFC 8707). */
  readonly resources: readonly string[];
  readonly upstream: UpstreamIdp;
  readonly exchange: readonly ExchangeClient[];
  readonly key: SigningKey;
  /** Hosts a registered client may redirect to, besides loopback. Empty: any https host. */
  readonly redirectHosts?: readonly string[];
  readonly accessTokenSeconds?: number;
  /**
   * How long one sign-in lasts, refreshes included (default 8 hours). Refreshing never extends it: after it the
   * person signs in at the company IdP again, so roles taken away there, or a removed account, take effect.
   */
  readonly refreshTokenSeconds?: number;
  readonly store?: BrokerStore;
  readonly clock?: () => number;
  readonly fetch?: typeof fetch;
  readonly logger?: boolean;
}

export const SCOPE = 'cordon';
const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';

const random = (bytes = 32) => randomBytes(bytes).toString('base64url');
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');
const sameSecret = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
const str = (v: unknown, max = 2048): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);
const claimOf = (p: JWTPayload, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (typeof o === 'object' && o !== null ? (o as Record<string, unknown>)[k] : undefined), p);
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? v.split(' ').filter(Boolean) : []);

/** A redirect URI a self-registered client may use: https, or http on loopback (native and CLI clients). */
export function redirectAllowed(uri: string, hosts: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash !== '' || u.username !== '' || u.password !== '') return false;
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  if (u.protocol === 'http:') return loopback;
  if (u.protocol !== 'https:') return false;
  return hosts.length === 0 || loopback || hosts.some((h) => u.hostname === h || (h.startsWith('.') && u.hostname.endsWith(h)));
}

/** Cordon's consent screen. Every value is escaped. */
function consentHtml(clientName: string, returnsTo: string, request: string, csrf: string): string {
  return [
    `<h1>Allow <span data-testid="client">${esc(clientName)}</span> to use Cordon as you?</h1>`,
    '<p>It will see and act on your company\'s data only as your role allows, and every screen it shows you is logged.',
    ` It returns to <code>${esc(returnsTo)}</code>.</p>`,
    '<p>Only continue if you started this from that app.</p>',
    `<form method="post" action="/authorize/consent"><input type="hidden" name="request" value="${esc(request)}"><input type="hidden" name="csrf" value="${esc(csrf)}">`,
    '<button name="decision" value="allow">Continue with your company account</button> <button class="secondary" name="decision" value="deny">Cancel</button></form>',
  ].join('\n');
}

interface UpstreamConfig { authorization_endpoint: string; token_endpoint: string; jwks_uri: string; issuer: string }

export async function buildBroker(o: BrokerOptions): Promise<FastifyInstance> {
  const now = o.clock ?? Date.now;
  const nowS = () => Math.floor(now() / 1000);
  const doFetch = o.fetch ?? fetch;
  const store = o.store ?? createMemoryBrokerStore(now);
  const accessTtl = o.accessTokenSeconds ?? 600;
  const refreshTtl = o.refreshTokenSeconds ?? 8 * 3600;
  const issuer = o.issuer.replace(/\/$/, '');
  const callback = `${issuer}/callback`;

  let upstream: UpstreamConfig | undefined;
  const upstreamConfig = async (): Promise<UpstreamConfig> => {
    if (upstream !== undefined) return upstream;
    const res = await doFetch(new URL('.well-known/openid-configuration', o.upstream.issuer.endsWith('/') ? o.upstream.issuer : `${o.upstream.issuer}/`), { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`the company IdP's discovery document answered ${String(res.status)}`);
    const d = (await res.json()) as Partial<UpstreamConfig>;
    if (d.issuer !== o.upstream.issuer.replace(/\/$/, '') && d.issuer !== o.upstream.issuer) throw new Error('the company IdP names another issuer');
    if (d.authorization_endpoint === undefined || d.token_endpoint === undefined || d.jwks_uri === undefined) throw new Error('the company IdP\'s discovery document is incomplete');
    upstream = d as UpstreamConfig;
    return upstream;
  };
  let upstreamJwks: ReturnType<typeof createRemoteJWKSet> | undefined;
  const ownJwks = { keys: [{ ...o.key.publicJwk, kid: o.key.kid, alg: 'EdDSA', use: 'sig' }] };
  const publicKey = await importJWK({ ...o.key.publicJwk, alg: 'EdDSA' }, 'EdDSA');

  const sign = (claims: Record<string, unknown>, sub: string, aud: string, ttl: number) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'EdDSA', kid: o.key.kid, typ: 'at+jwt' }).setIssuer(issuer).setSubject(sub).setAudience(aud)
      .setIssuedAt(nowS()).setExpirationTime(nowS() + ttl).setJti(random(16)).sign(o.key.privateKey);
  const userClaims = (u: BrokerUser) => ({ tid: u.tenantId, roles: [...u.roles], ...(u.email === undefined ? {} : { email: u.email }), ...(u.name === undefined ? {} : { name: u.name }) });
  // The sign-in's end is fixed when the person signs in; each refresh token and access token stops by then.
  const issueFor = async (client: RegisteredClient, user: BrokerUser, resource: string, family: string, sessionEndsAt = now() + refreshTtl * 1000) => {
    const ttl = Math.max(1, Math.min(accessTtl, Math.floor((sessionEndsAt - now()) / 1000)));
    const access = await sign({ ...userClaims(user), client_id: client.clientId, scope: SCOPE }, user.sub, resource, ttl);
    const refresh = random();
    await store.putRefresh(s256(refresh), { clientId: client.clientId, user, resource, family, expiresAt: sessionEndsAt, sessionEndsAt });
    return { access_token: access, token_type: 'Bearer', expires_in: ttl, refresh_token: refresh, scope: SCOPE };
  };

  const app = Fastify({ logger: o.logger ?? false, bodyLimit: 32 * 1024 });
  await app.register(formbody);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
  });
  const oauthError = (reply: FastifyReply, status: number, error: string, description: string) => reply.code(status).send({ error, error_description: description });
  // Browsers apply form-action to the redirects a form submission follows, so a form whose answer
  // redirects elsewhere (the company IdP, or the client's redirect URI) must list those origins too.
  const page = (reply: FastifyReply, status: number, title: string, body: string, formTargets: readonly string[] = []) =>
    reply.code(status).header('content-security-policy', `default-src 'none'; style-src 'unsafe-inline'; form-action ${["'self'", ...formTargets].join(' ')}; frame-ancestors 'none'`).type('text/html; charset=utf-8')
      .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<style>body{font:15px system-ui;background:#141414;color:#ece9e2;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:420px;padding:24px;border:1px solid #333;border-radius:10px}
h1{font-size:18px}button{padding:10px 14px;border-radius:6px;border:1px solid #555;background:#ece9e2;color:#141414;font-weight:600;cursor:pointer}button.secondary{background:transparent;color:#ece9e2}code{color:#bbb}</style>
<main>${body}</main>`);

  app.get('/healthz', async () => ({ status: 'ok', service: 'cordon-oauth' }));
  app.get('/jwks', async () => ownJwks);
  app.get('/.well-known/oauth-authorization-server', async () => ({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token', TOKEN_EXCHANGE],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  }));

  // ---------- dynamic client registration (RFC 7591), public clients only ----------
  app.post<{ Body: Record<string, unknown> }>('/register', async (req, reply) => {
    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
    if (uris.length === 0 || uris.length > 10) return oauthError(reply, 400, 'invalid_redirect_uri', 'Register one to ten redirect URIs.');
    const bad = uris.find((u) => !redirectAllowed(u, o.redirectHosts ?? []));
    if (bad !== undefined) return oauthError(reply, 400, 'invalid_redirect_uri', `Not an allowed redirect URI: ${bad.slice(0, 200)}`);
    const method = b.token_endpoint_auth_method ?? 'none';
    if (method !== 'none' && method !== 'client_secret_post' && method !== 'client_secret_basic') {
      return oauthError(reply, 400, 'invalid_client_metadata', 'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic.');
    }
    const name = [...(str(b.client_name, 100) ?? 'An unnamed MCP client')].filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join('');
    // Some hosts (Claude among them) register as confidential clients. They still use PKCE; the secret is checked as well.
    const secret = method === 'none' ? undefined : random(32);
    const client: RegisteredClient = { clientId: `mcp_${random(18)}`, name, redirectUris: uris, createdAt: now(), ...(secret === undefined ? {} : { secretHash: s256(secret) }) };
    if (!(await store.putClient(client))) return oauthError(reply, 503, 'temporarily_unavailable', 'Too many registered clients.');
    return reply.code(201).send({
      client_id: client.clientId, client_id_issued_at: Math.floor(client.createdAt / 1000), client_name: name, redirect_uris: uris,
      ...(secret === undefined ? {} : { client_secret: secret, client_secret_expires_at: 0 }),
      token_endpoint_auth_method: method, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: SCOPE,
    });
  });

  // ---------- authorization: validate, then Cordon's own consent screen ----------
  app.get<{ Querystring: Record<string, string | undefined> }>('/authorize', async (req, reply) => {
    const q = req.query;
    const client = q.client_id === undefined ? undefined : await store.getClient(q.client_id);
    const redirect = q.redirect_uri;
    // Without a known client and one of its redirect URIs, never redirect: show the error here.
    if (client === undefined || redirect === undefined || !client.redirectUris.includes(redirect)) {
      return page(reply, 400, 'Sign-in error', '<h1>This sign-in link is not valid</h1><p>The app that sent you here is not registered with Cordon, or asked to return somewhere it did not register.</p>');
    }
    const back = (error: string, description: string) => {
      const to = new URL(redirect);
      to.searchParams.set('error', error);
      to.searchParams.set('error_description', description);
      if (q.state !== undefined) to.searchParams.set('state', q.state);
      to.searchParams.set('iss', issuer);
      return reply.redirect(to.toString(), 302);
    };
    if (q.response_type !== 'code') return back('unsupported_response_type', 'Only the code flow is supported.');
    if (q.code_challenge_method !== 'S256' || str(q.code_challenge, 128) === undefined) return back('invalid_request', 'PKCE with S256 is required.');
    // Clients differ on a trailing slash; the token's audience is always the configured URL.
    const asked = q.resource ?? (o.resources.length === 1 ? o.resources[0] : undefined);
    const resource = asked === undefined ? undefined : o.resources.find((r) => r.replace(/\/$/, '') === asked.replace(/\/$/, ''));
    if (resource === undefined) return back('invalid_target', 'Unknown resource.');
    if (q.scope !== undefined && !q.scope.split(' ').every((s) => s === SCOPE || s === 'offline_access' || s === '')) return back('invalid_scope', `Only the "${SCOPE}" scope exists.`);
    const id = random(18);
    const csrf = random(18);
    await store.putPending(id, {
      clientId: client.clientId, redirectUri: redirect, codeChallenge: q.code_challenge ?? '', resource, csrf,
      ...(q.state === undefined ? {} : { state: q.state }), expiresAt: now() + 10 * 60_000,
    });
    reply.header('set-cookie', `cordon_consent=${csrf}; Path=/authorize; HttpOnly; SameSite=Lax; Max-Age=600${issuer.startsWith('https:') ? '; Secure' : ''}`);
    return page(reply, 200, 'Allow access to Cordon', consentHtml(client.name, new URL(redirect).host, id, csrf), [new URL(o.upstream.issuer).origin, new URL(redirect).origin]);
  });

  app.post<{ Body: Record<string, string | undefined> }>('/authorize/consent', async (req, reply) => {
    const id = req.body.request ?? '';
    const p = await store.takePending(id);
    const cookie = /(?:^|;\s*)cordon_consent=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (p === undefined || p.expiresAt < now() || req.body.csrf === undefined || !sameSecret(req.body.csrf, p.csrf) || cookie === undefined || !sameSecret(cookie, p.csrf)) {
      return page(reply, 400, 'Sign-in error', '<h1>This sign-in has expired</h1><p>Go back to the app and start again.</p>');
    }
    if (req.body.decision !== 'allow') {
      const to = new URL(p.redirectUri);
      to.searchParams.set('error', 'access_denied');
      if (p.state !== undefined) to.searchParams.set('state', p.state);
      to.searchParams.set('iss', issuer);
      return reply.redirect(to.toString(), 302);
    }
    const up = await upstreamConfig();
    const upstreamState = random(18);
    const verifier = random(32);
    const nonce = random(18);
    await store.putUpstream(upstreamState, { pending: p, verifier, nonce, expiresAt: now() + 10 * 60_000 });
    const to = new URL(up.authorization_endpoint);
    to.searchParams.set('response_type', 'code');
    to.searchParams.set('client_id', o.upstream.clientId);
    to.searchParams.set('redirect_uri', callback);
    to.searchParams.set('scope', o.upstream.scope ?? 'openid profile email');
    to.searchParams.set('state', upstreamState);
    to.searchParams.set('nonce', nonce);
    to.searchParams.set('code_challenge', s256(verifier));
    to.searchParams.set('code_challenge_method', 'S256');
    return reply.redirect(to.toString(), 302);
  });

  // ---------- back from the company IdP ----------
  app.get<{ Querystring: Record<string, string | undefined> }>('/callback', async (req, reply) => {
    const u = req.query.state === undefined ? undefined : await store.takeUpstream(req.query.state);
    if (u === undefined || u.expiresAt < now()) return page(reply, 400, 'Sign-in error', '<h1>This sign-in has expired</h1><p>Go back to the app and start again.</p>');
    const p = u.pending;
    const fail = (error: string, description: string) => {
      const to = new URL(p.redirectUri);
      to.searchParams.set('error', error);
      to.searchParams.set('error_description', description);
      if (p.state !== undefined) to.searchParams.set('state', p.state);
      to.searchParams.set('iss', issuer);
      return reply.redirect(to.toString(), 302);
    };
    if (req.query.error !== undefined || req.query.code === undefined) return fail('access_denied', 'The company sign-in did not complete.');
    const up = await upstreamConfig();
    let idToken: string | undefined;
    try {
      const res = await doFetch(up.token_endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: req.query.code, redirect_uri: callback, client_id: o.upstream.clientId, client_secret: o.upstream.clientSecret, code_verifier: u.verifier }),
      });
      if (res.ok) idToken = str(((await res.json()) as { id_token?: unknown }).id_token, 16_384);
    } catch {
      idToken = undefined;
    }
    if (idToken === undefined) return fail('server_error', 'The company IdP did not return a sign-in.');
    let claims: JWTPayload;
    try {
      upstreamJwks ??= createRemoteJWKSet(new URL(up.jwks_uri), { cooldownDuration: 30_000, timeoutDuration: 3000 });
      ({ payload: claims } = await jwtVerify(idToken, upstreamJwks, { issuer: up.issuer, audience: o.upstream.clientId, clockTolerance: 30, requiredClaims: ['sub', 'exp'] }));
    } catch {
      return fail('server_error', 'The company IdP\'s sign-in could not be verified.');
    }
    if (claims.nonce !== u.nonce) return fail('server_error', 'The company IdP\'s sign-in does not match this request.');
    const tenant = o.upstream.fixedTenant ?? claimOf(claims, o.upstream.tenantClaim ?? 'tid');
    if (typeof tenant !== 'string' || tenant === '') return fail('access_denied', 'Your company account names no tenant.');
    const email = claimOf(claims, o.upstream.emailClaim ?? 'email');
    const name = claimOf(claims, o.upstream.nameClaim ?? 'name');
    const user: BrokerUser = {
      sub: String(claims.sub), tenantId: tenant, roles: listOf(claimOf(claims, o.upstream.rolesClaim ?? 'roles')).slice(0, 50),
      ...(typeof email === 'string' ? { email } : {}), ...(typeof name === 'string' ? { name: name.slice(0, 100) } : {}),
    };
    const code = random();
    await store.putCode(s256(code), { clientId: p.clientId, redirectUri: p.redirectUri, codeChallenge: p.codeChallenge, resource: p.resource, user, expiresAt: now() + 60_000 });
    const to = new URL(p.redirectUri);
    to.searchParams.set('code', code);
    if (p.state !== undefined) to.searchParams.set('state', p.state);
    to.searchParams.set('iss', issuer);
    return reply.redirect(to.toString(), 302);
  });

  // ---------- tokens ----------
  const basicAuth = (req: FastifyRequest): { id: string; secret: string } | undefined => {
    const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(req.headers.authorization ?? '');
    if (m?.[1] === undefined) return undefined;
    const [id, secret] = Buffer.from(m[1], 'base64').toString('utf8').split(':');
    return id === undefined || secret === undefined ? undefined : { id: decodeURIComponent(id), secret: decodeURIComponent(secret) };
  };

  /** The registered client making a token request: its id from the body or Basic auth, and its secret if it has one. */
  const registeredClient = async (req: FastifyRequest, b: Record<string, string | undefined>): Promise<RegisteredClient | 'bad_secret' | undefined> => {
    const basic = basicAuth(req);
    const id = basic?.id ?? b.client_id;
    if (id === undefined || (basic !== undefined && b.client_id !== undefined && b.client_id !== basic.id)) return undefined;
    const client = await store.getClient(id);
    if (client?.secretHash === undefined) return client;
    const secret = basic?.secret ?? b.client_secret;
    return secret !== undefined && sameSecret(s256(secret), client.secretHash) ? client : 'bad_secret';
  };

  app.post<{ Body: Record<string, string | undefined> }>('/token', async (req, reply) => {
    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, string | undefined>;
    const grant = b.grant_type;

    if (grant === 'authorization_code') {
      const client = await registeredClient(req, b);
      if (client === 'bad_secret') return oauthError(reply, 401, 'invalid_client', 'Wrong client secret.');
      const c = b.code === undefined ? undefined : await store.takeCode(s256(b.code));
      if (c === undefined || c.expiresAt < now() || client === undefined || c.clientId !== client.clientId || c.redirectUri !== b.redirect_uri) {
        return oauthError(reply, 400, 'invalid_grant', 'The code is unknown, used, expired or not for this client.');
      }
      if (b.code_verifier === undefined || s256(b.code_verifier) !== c.codeChallenge) return oauthError(reply, 400, 'invalid_grant', 'PKCE verification failed.');
      if (b.resource !== undefined && b.resource.replace(/\/$/, '') !== c.resource.replace(/\/$/, '')) return oauthError(reply, 400, 'invalid_target', 'The resource does not match the authorization.');
      return issueFor(client, c.user, c.resource, random(12));
    }

    if (grant === 'refresh_token') {
      const caller = await registeredClient(req, b);
      if (caller === 'bad_secret') return oauthError(reply, 401, 'invalid_client', 'Wrong client secret.');
      const hash = b.refresh_token === undefined ? undefined : s256(b.refresh_token);
      const r = hash === undefined ? undefined : await store.takeRefresh(hash);
      if (r === undefined) {
        // A refresh token used twice means it leaked: end that whole sign-in.
        if (hash !== undefined) await store.revokeFamilyOf(hash);
        return oauthError(reply, 400, 'invalid_grant', 'The refresh token is unknown, used or expired.');
      }
      const client = await store.getClient(r.clientId);
      if (r.expiresAt < now() || client === undefined || caller?.clientId !== r.clientId) return oauthError(reply, 400, 'invalid_grant', 'The refresh token is not valid for this client.');
      if (b.resource !== undefined && b.resource.replace(/\/$/, '') !== r.resource.replace(/\/$/, '')) return oauthError(reply, 400, 'invalid_target', 'The resource does not match.');
      if (await store.familyRevoked(r.family)) return oauthError(reply, 400, 'invalid_grant', 'This sign-in was ended.');
      return issueFor(client, r.user, r.resource, r.family, Math.min(r.sessionEndsAt ?? r.expiresAt, r.expiresAt));
    }

    if (grant === TOKEN_EXCHANGE) {
      // The MCP server (a confidential client) trades the person's token for one meant for the proxy.
      const creds = basicAuth(req) ?? (b.client_id !== undefined && b.client_secret !== undefined ? { id: b.client_id, secret: b.client_secret } : undefined);
      const ex = creds === undefined ? undefined : o.exchange.find((e) => e.clientId === creds.id);
      if (creds === undefined || ex === undefined || !sameSecret(creds.secret, ex.clientSecret)) return oauthError(reply, 401, 'invalid_client', 'Unknown client or wrong secret.');
      if (b.subject_token_type !== ACCESS_TOKEN_TYPE || b.subject_token === undefined) return oauthError(reply, 400, 'invalid_request', 'Send an access token as the subject token.');
      if ((b.audience ?? ex.audience) !== ex.audience) return oauthError(reply, 400, 'invalid_target', 'That audience is not allowed for this client.');
      let subject: JWTPayload;
      try {
        ({ payload: subject } = await jwtVerify(b.subject_token, publicKey, {
          issuer, audience: [...o.resources], algorithms: ['EdDSA'], requiredClaims: ['sub', 'exp', 'tid'],
        }));
      } catch {
        return oauthError(reply, 400, 'invalid_grant', 'The subject token is not a valid Cordon token for an MCP server.');
      }
      const ttl = Math.max(1, Math.min(accessTtl, (subject.exp ?? 0) - nowS()));
      // The name the MCP client registered with, so people see "through Claude" rather than its id.
      const agentClient = typeof subject.client_id === 'string' ? await store.getClient(subject.client_id) : undefined;
      const token = await sign({
        tid: subject.tid, roles: listOf(subject.roles), ...(typeof subject.email === 'string' ? { email: subject.email } : {}), ...(typeof subject.name === 'string' ? { name: subject.name } : {}),
        client_id: subject.client_id, ...(agentClient === undefined ? {} : { client_name: agentClient.name }), act: { sub: ex.clientId }, scope: SCOPE,
      }, String(subject.sub), ex.audience, ttl);
      return { access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: 'Bearer', expires_in: ttl };
    }

    return oauthError(reply, 400, 'unsupported_grant_type', 'Use authorization_code, refresh_token or token exchange.');
  });

  return app;
}

/** For tests and tooling: what a token issued by this broker says, without checking it. */
export const peek = (token: string) => decodeJwt(token);
