// The provider layer against local stand-ins: a JWKS server, OpenFeature's in-memory provider, and
// flag, webhook and OPA servers. Happy path, fail closed on timeout / 500 / bad payload, HMAC signatures,
// and the cache: the Render Gate may be answered from it, the Action Gate never.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
import { InMemoryProvider, OpenFeature } from '@openfeature/server-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AuthError, createHttpFlagProvider, createOidcIdentity, createOpaPolicyProvider, createOpenFeatureFlagProvider, createWebhookPolicyProvider,
  fromProviders, signBody, SIGNATURE_HEADER, type FlagProvider, type IdentityProvider, type PolicyProvider,
} from '../index';

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;
let handler: Handler = (_q, _b, res) => res.end('{}');
let server: Server;
let base: string;
const json = (res: ServerResponse, status: number, v: unknown) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(v));
};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => handler(req, body, res));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('oidc identity (local JWKS)', () => {
  let jwk: JWK;
  let sign: (claims: Record<string, unknown>, opts?: { exp?: string; key?: PrivateKey }) => Promise<string>;
  let otherKey: PrivateKey;
  beforeAll(async () => {
    const kp = await generateKeyPair('ES256');
    otherKey = (await generateKeyPair('ES256')).privateKey;
    jwk = { ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
    sign = (claims, opts = {}) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' }).setIssuer('https://idp.example').setAudience('cordon')
      .setSubject(String(claims.sub ?? 'u1')).setIssuedAt().setExpirationTime(opts.exp ?? '5m').sign(opts.key ?? kp.privateKey);
  });
  const identity = (): IdentityProvider => {
    handler = (req, _b, res) => (req.url === '/jwks' ? json(res, 200, { keys: [jwk] }) : json(res, 404, {}));
    return createOidcIdentity({ jwksUrl: `${base}/jwks`, issuer: 'https://idp.example', audience: 'cordon', tenantClaim: 'org', rolesClaim: 'groups', claims: ['department'] });
  };

  it('maps sub, tenant, roles, email and chosen claims from a valid token', async () => {
    const id = await identity().verify(await sign({ sub: 'sam', org: 'northwind', groups: ['support'], email: 'sam@northwind.example', department: 'billing' }));
    expect(id).toEqual({ sub: 'sam', tenantId: 'northwind', roles: ['support'], email: 'sam@northwind.example', claims: { department: 'billing' } });
  });

  it('carries the person\'s name and an agent\'s registered name for display, and ignores a name with no agent', async () => {
    const p = identity();
    const agent = await p.verify(await sign({ sub: 'u-sam', org: 'northwind', groups: ['support'], name: 'Sam Reyes', client_id: 'mcp_5Pua', client_name: 'Claude', act: { sub: 'cordon-mcp' } }));
    expect(agent).toMatchObject({ sub: 'u-sam', name: 'Sam Reyes', agent: 'mcp_5Pua', agentName: 'Claude' });
    const person = await p.verify(await sign({ sub: 'u-sam', org: 'northwind', name: 'Sam Reyes', client_name: 'Claude' }));
    expect(person.agentName).toBeUndefined();
  });

  it('refuses missing, expired, wrongly signed and tenant-less tokens', async () => {
    const p = identity();
    await expect(p.verify('')).rejects.toBeInstanceOf(AuthError);
    await expect(p.verify(await sign({ org: 'northwind' }, { exp: '-1m' }))).rejects.toBeInstanceOf(AuthError);
    await expect(p.verify(await sign({ org: 'northwind' }, { key: otherKey }))).rejects.toBeInstanceOf(AuthError);
    await expect(p.verify(await sign({ groups: ['support'] }))).rejects.toThrow('no tenant');
    await expect(p.verify('not.a.jwt')).rejects.toBeInstanceOf(AuthError);
  });
});

describe('openfeature flags (in-memory provider)', () => {
  it('passes targetingKey, tenantId and roles, and is false for an unknown flag', async () => {
    await OpenFeature.setProviderAndWait('providers-test', new InMemoryProvider({
      refunds_v2: { disabled: false, defaultVariant: 'off', variants: { on: true, off: false }, contextEvaluator: (ctx) => (ctx.tenantId === 'northwind' && Array.isArray(ctx.roles) && ctx.roles.includes('support') && ctx.targetingKey === 'sam' ? 'on' : 'off') },
    }));
    const f = createOpenFeatureFlagProvider(OpenFeature.getClient('providers-test'));
    expect(await f.evaluate('refunds_v2', { sub: 'sam', tenantId: 'northwind', roles: ['support'] }, { bypassCache: true })).toBe(true);
    expect(await f.evaluate('refunds_v2', { sub: 'sam', tenantId: 'globex', roles: ['support'] }, { bypassCache: true })).toBe(false);
    expect(await f.evaluate('no_such_flag', { sub: 'sam', tenantId: 'northwind', roles: [] }, { bypassCache: true })).toBe(false);
  });
});

describe('http flags', () => {
  const ctx = { sub: 'sam', tenantId: 'northwind', roles: ['support'] };
  it('reads { value }, sends the Bearer token, and signs the body when asked', async () => {
    let seen: { auth?: string; sig?: string; body: string } = { body: '' };
    handler = (req, body, res) => {
      seen = { body, ...(req.headers.authorization === undefined ? {} : { auth: req.headers.authorization }), ...(typeof req.headers[SIGNATURE_HEADER] === 'string' ? { sig: req.headers[SIGNATURE_HEADER] } : {}) };
      json(res, 200, { value: (JSON.parse(body) as { key: string }).key === 'refunds_v2' });
    };
    expect(await createHttpFlagProvider({ url: `${base}/flags`, bearer: 't0k' }).evaluate('refunds_v2', ctx, { bypassCache: true })).toBe(true);
    expect(seen.auth).toBe('Bearer t0k');
    expect(JSON.parse(seen.body)).toEqual({ key: 'refunds_v2', context: { targetingKey: 'sam', tenantId: 'northwind', roles: ['support'] } });
    expect(await createHttpFlagProvider({ url: `${base}/flags`, hmacSecret: 's3cret' }).evaluate('credits_panel', ctx, { bypassCache: true })).toBe(false);
    expect(seen.sig).toBe(signBody('s3cret', seen.body));
  });

  it('is false on timeout, 500 and a malformed answer', async () => {
    const f = createHttpFlagProvider({ url: `${base}/flags`, timeoutMs: 150 });
    handler = (_q, _b, res) => setTimeout(() => json(res, 200, { value: true }), 400);
    expect(await f.evaluate('refunds_v2', ctx, { bypassCache: true })).toBe(false);
    handler = (_q, _b, res) => json(res, 500, { value: true });
    expect(await f.evaluate('refunds_v2', ctx, { bypassCache: true })).toBe(false);
    handler = (_q, _b, res) => { res.statusCode = 200; res.end('yes'); };
    expect(await f.evaluate('refunds_v2', ctx, { bypassCache: true })).toBe(false);
    handler = (_q, _b, res) => json(res, 200, { value: 'true' });
    expect(await f.evaluate('refunds_v2', ctx, { bypassCache: true })).toBe(false);
  });
});

const req = { subject: { id: 'sam', roles: ['support'], claims: {} }, tenantId: 'northwind', action: 'refunds:create' } as const;

describe('webhook policy', () => {
  it('posts the request with an HMAC signature, and reads allow, reason and ruleCode', async () => {
    let ok = true;
    handler = (r, body, res) => {
      ok = r.headers[SIGNATURE_HEADER] === signBody('hook-secret', body);
      const b = JSON.parse(body) as { action: string; tenantId: string; subject: { id: string } };
      json(res, 200, b.action === 'refunds:create' ? { allow: true } : { allow: false, reason: 'Not on weekends.', ruleCode: 'weekend-freeze' });
    };
    const p = createWebhookPolicyProvider({ url: `${base}/authorize`, hmacSecret: 'hook-secret' });
    expect(await p.authorize(req, { bypassCache: true })).toEqual({ allow: true });
    expect(ok).toBe(true);
    expect(await p.authorize({ ...req, action: 'credits:issue' }, { bypassCache: true })).toEqual({ allow: false, reason: 'Not on weekends.', ruleCode: 'weekend-freeze' });
  });

  it('denies on timeout, non-200 and an answer without a boolean allow', async () => {
    const p = createWebhookPolicyProvider({ url: `${base}/authorize` });
    handler = (_q, _b, res) => setTimeout(() => json(res, 200, { allow: true }), 400);
    expect(await p.authorize(req, { bypassCache: true })).toMatchObject({ allow: false, ruleCode: 'policy-unavailable' });
    handler = (_q, _b, res) => json(res, 500, { allow: true });
    expect(await p.authorize(req, { bypassCache: true })).toMatchObject({ allow: false });
    handler = (_q, _b, res) => json(res, 201, { allow: true });
    expect(await p.authorize(req, { bypassCache: true })).toMatchObject({ allow: false });
    handler = (_q, _b, res) => json(res, 200, { allow: 'yes' });
    expect(await p.authorize(req, { bypassCache: true })).toMatchObject({ allow: false, ruleCode: 'policy-malformed' });
  });
});

describe('opa policy (Data API)', () => {
  it('asks /v1/data/<path> with { input }, reads true or { allow, reason }, and denies on failure', async () => {
    let path = '';
    handler = (r, body, res) => {
      path = r.url ?? '';
      const { input } = JSON.parse(body) as { input: { action: string; subject: { roles: string[] } } };
      json(res, 200, input.action === 'refunds:create' ? { result: input.subject.roles.includes('support') } : { result: { allow: false, reason: 'Finance only.' } });
    };
    const p = createOpaPolicyProvider({ url: base, policyPath: 'cordon/allow' });
    expect(await p.authorize(req, { bypassCache: true })).toEqual({ allow: true });
    expect(path).toBe('/v1/data/cordon/allow');
    expect(await p.authorize({ ...req, action: 'credits:read' }, { bypassCache: true })).toEqual({ allow: false, reason: 'Finance only.' });
    handler = (_q, _b, res) => json(res, 200, {}); // undefined result: no decision
    expect(await p.authorize(req, { bypassCache: true })).toMatchObject({ allow: false });
    handler = (_q, _b, res) => setTimeout(() => json(res, 200, { result: true }), 400);
    expect(await p.authorize(req, { bypassCache: true })).toMatchObject({ allow: false, ruleCode: 'policy-unavailable' });
    expect(() => createOpaPolicyProvider({ url: base, policyPath: '../admin' })).toThrow();
  });
});

describe('cache: Render Gate may use it, Action Gate never does', () => {
  it('answers a render from the cache within the TTL, asks live on bypassCache, and the live answer replaces the cached one', async () => {
    let now = 0;
    let allow = true;
    let policyCalls = 0;
    let flagCalls = 0;
    const policy: PolicyProvider = { authorize: async () => { policyCalls++; return { allow }; } };
    const flags: FlagProvider = { evaluate: async () => { flagCalls++; return allow; } };
    const identity: IdentityProvider = { verify: async () => ({ sub: 'sam', tenantId: 'northwind', roles: ['support'], claims: {} }) };
    const { auth, flags: f } = fromProviders({ identity, policy, flags, renderCacheTtlMs: 15_000, clock: () => now });
    const p = await auth.verify('t');
    expect(await auth.check(p, 'refunds:create')).toEqual({ allow: true });
    allow = false; // revoked mid-session
    expect(await auth.check(p, 'refunds:create')).toEqual({ allow: true }); // render: cached
    expect(await f.evaluate({ tenantId: 'northwind', userId: 'sam' }, ['refunds_v2'], { bypassCache: true })).toEqual({ refunds_v2: false });
    expect(await auth.check(p, 'refunds:create', undefined, { bypassCache: true })).toEqual({ allow: false }); // action: live
    expect(await auth.check(p, 'refunds:create')).toEqual({ allow: false }); // the live answer replaced the cached one
    now = 16_000;
    allow = true;
    expect(await auth.check(p, 'refunds:create')).toEqual({ allow: true }); // TTL over: asked again
    expect(policyCalls).toBe(3);
    expect(flagCalls).toBe(1);
  });

  it('never caches a denial that only says the policy service did not answer', async () => {
    let up = false;
    let calls = 0;
    const policy: PolicyProvider = {
      authorize: async () => {
        calls++;
        return up ? { allow: true } : { allow: false, reason: 'The policy service is not answering, so this is denied.', ruleCode: 'policy-unavailable' };
      },
    };
    const flags: FlagProvider = { evaluate: async () => true };
    const identity: IdentityProvider = { verify: async () => ({ sub: 'sam', tenantId: 'northwind', roles: ['support'], claims: {} }) };
    const { auth } = fromProviders({ identity, policy, flags, renderCacheTtlMs: 15_000, clock: () => 0 });
    const p = await auth.verify('t');
    expect((await auth.check(p, 'refunds:create')).allow).toBe(false); // a cold start: denied, fail-closed
    up = true;
    expect(await auth.check(p, 'refunds:create')).toEqual({ allow: true }); // the next screen asks again
    expect(calls).toBe(2);
  });
});

describe('agentOf: a delegated token names the agent acting for the person', () => {
  it('reads the client from a token exchanged by the OAuth broker, the act subject otherwise, and nothing without act', async () => {
    const { agentOf } = await import('./identity');
    expect(agentOf({ sub: 'sam', act: { sub: 'cordon-mcp' }, client_id: 'claude-desktop' })).toBe('claude-desktop');
    expect(agentOf({ sub: 'sam', act: { sub: 'cordon-mcp' } })).toBe('cordon-mcp');
    expect(agentOf({ sub: 'sam', act: {} })).toBe('agent');
    expect(agentOf({ sub: 'sam', client_id: 'claude-desktop' })).toBeUndefined();
  });
});
