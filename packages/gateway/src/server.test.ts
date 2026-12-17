import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { generatePem, loadSigningKeys } from './core/keys';
import { issueSession } from './core/sessions';
import type { Approval } from './core/approvals';
import { API_SECURITY_HEADERS, buildServer } from './server';
import { ALL_TEST_ELEMENTS, TEST_IDS, TEST_OTHER_VENDOR_KEY, TEST_VENDOR_KEY, createTestGateway, type TestGateway } from './testing';

let gw: TestGateway;
let app: FastifyInstance;
let clock: number;

beforeEach(async () => {
  clock = Date.parse('2026-12-17T10:00:00Z');
  gw = await createTestGateway({ now: () => clock });
  app = buildServer(gw.deps);
  await app.ready();
});
afterEach(async () => app.close());

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const vendor = { authorization: `Bearer ${TEST_VENDOR_KEY}` };
const analyst = () => gw.mint('acme', 'ana', 'analyst', ALL_TEST_ELEMENTS);
const lead = () => gw.mint('acme', 'sam', 'soc-lead', ALL_TEST_ELEMENTS);
const isolate = (token: string, id = 'hst_a1') =>
  app.inject({ method: 'POST', url: '/v1/actions', headers: auth(token), payload: { upstream: 'halvard', operationId: 'isolateHost', params: { id }, body: { reason: 'beaconing to a known C2' } } });
const auditOf = async (tenant: string) => gw.store.listAudit(tenant, { limit: 1000 });

describe('probes and headers', () => {
  it('answers health and readiness, with security headers everywhere', async () => {
    expect((await app.inject({ method: 'GET', url: '/healthz' })).json()).toEqual({ status: 'ok', service: 'gateway' });
    expect((await app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
    for (const url of ['/healthz', '/nope', '/v1/session']) {
      const res = await app.inject({ method: 'GET', url });
      for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) expect(res.headers[name], `${url} ${name}`).toBe(value);
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });
  it('reports not ready when a store is down', async () => {
    const broken = buildServer({ ...gw.deps, sessions: { ...gw.deps.sessions, ping: () => Promise.reject(new Error('down')), isRevoked: () => Promise.resolve(false), revoke: () => Promise.resolve(), close: () => Promise.resolve() } });
    expect((await broken.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(503);
    await broken.close();
  });
  it('publishes the public signing key', async () => {
    const jwks = (await app.inject({ method: 'GET', url: '/.well-known/jwks.json' })).json<{ keys: Record<string, unknown>[] }>();
    expect(jwks.keys[0]).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
    expect(jwks.keys[0]).not.toHaveProperty('d');
  });
});

describe('sessions (vendor backend)', () => {
  const body = { tenantId: TEST_IDS.acme, user: { id: 'ana', role: 'analyst' }, elements: ['halvard.hosts'] };
  it('issues a short-lived session for the vendor’s own tenant and audits it', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/sessions', headers: vendor, payload: body });
    expect(res.statusCode).toBe(201);
    const { token, expiresAt } = res.json<{ token: string; expiresAt: string }>();
    expect(Date.parse(expiresAt) - clock).toBe(600_000);
    const me = await app.inject({ method: 'GET', url: '/v1/session', headers: auth(token) });
    expect(me.json()).toMatchObject({ userId: 'ana', role: 'analyst', elements: ['halvard.hosts'] });
    expect((await auditOf(TEST_IDS.acme)).at(-1)).toMatchObject({ action: 'session.issued', actor: { type: 'vendor' }, rule: 'vendor:owns-tenant' });
  });
  it('refuses missing or wrong vendor keys, other vendors’ tenants, unknown elements and long lifetimes', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/sessions', payload: body })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/sessions', headers: { authorization: 'Bearer fct_sk_wrong_key_0000000000' }, payload: body })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/sessions', headers: { authorization: `Bearer ${TEST_OTHER_VENDOR_KEY}` }, payload: body })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/v1/sessions', headers: vendor, payload: { ...body, elements: ['halvard.everything'] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/v1/sessions', headers: vendor, payload: { ...body, ttlSeconds: 86_400 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/v1/sessions', headers: vendor, payload: { ...body, extra: 1 } })).statusCode).toBe(400);
  });
  it('revokes a session; another vendor cannot', async () => {
    const token = await analyst();
    expect((await app.inject({ method: 'POST', url: '/v1/sessions/revoke', headers: { authorization: `Bearer ${TEST_OTHER_VENDOR_KEY}` }, payload: { token } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/v1/session', headers: auth(token) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/sessions/revoke', headers: vendor, payload: { token } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/session', headers: auth(token) })).statusCode).toBe(401);
  });
});

describe('forged and stale tokens', () => {
  it('rejects a tampered payload, a foreign key, an expired session and a raw vendor key', async () => {
    const token = await analyst();
    const [h, p, sig] = token.split('.');
    const claims = JSON.parse(Buffer.from(p ?? '', 'base64url').toString()) as Record<string, unknown>;
    const forged = `${h ?? ''}.${Buffer.from(JSON.stringify({ ...claims, tid: TEST_IDS.borealis, rol: 'soc-lead' })).toString('base64url')}.${sig ?? ''}`;
    const pem = generatePem();
    const otherKeys = await loadSigningKeys(pem.privatePem, pem.publicPem);
    const foreign = (await issueSession(otherKeys, { vendorId: TEST_IDS.vendor, tenantId: TEST_IDS.acme, userId: 'x', role: 'soc-lead', elements: ['halvard.hosts'], surface: 'web' }, clock)).token;
    for (const t of [forged, foreign, 'not.a.jwt', TEST_VENDOR_KEY]) {
      const res = await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(t) });
      expect(res.statusCode, t.slice(0, 20)).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized', message: 'A valid element session is required.' });
    }
    clock += 11 * 60_000;
    expect((await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(token) })).statusCode).toBe(401);
    expect(gw.upstream.calls).toEqual([]);
  });
});

describe('reads through the proxy', () => {
  it('reads with the tenant’s own upstream credential, which never reaches the response', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts?limit=5&debug=1', headers: auth(await analyst()) });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('acme-ws-0142');
    expect(res.body).not.toContain('bcu-private-host');
    expect(res.body).not.toContain('hv_test');
    expect(gw.upstream.calls).toEqual([{ method: 'GET', path: '/hosts?limit=5', org: 'acme' }]);
    expect((await auditOf(TEST_IDS.acme)).at(-1)).toMatchObject({ action: 'read', decision: 'allow', target: { operationId: 'listHosts', element: 'halvard.hosts' } });
  });
  it('denies elements the session does not hold, and logs the denial with its rule', async () => {
    const token = await gw.mint('acme', 'ana', 'analyst', ['halvard.alerts']);
    const res = await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(token) });
    expect(res.statusCode).toBe(403);
    expect(gw.upstream.calls).toEqual([]);
    expect((await auditOf(TEST_IDS.acme)).at(-1)).toMatchObject({ action: 'access.denied', decision: 'deny', rule: 'session:element-not-granted' });
  });
  it('reaches only reads the spec defines', async () => {
    const token = await analyst();
    for (const [url, status] of [
      ['/v1/upstreams/halvard/admin', 404],
      ['/v1/upstreams/halvard/hosts/hst_a1/isolate', 404],
      ['/v1/upstreams/halvard/hosts/..%2F..%2Fusers', 404],
      ['/v1/upstreams/halvard/hosts/%2E%2E', 404],
      ['/v1/upstreams/halvard/hosts/a%20b', 400],
      ['/v1/upstreams/nope/hosts', 404],
      ['/v1/upstreams/__proto__/hosts', 404],
    ] as const) {
      expect((await app.inject({ method: 'GET', url, headers: auth(token) })).statusCode, url).toBe(status);
    }
    expect(gw.upstream.calls).toEqual([]);
  });
  it('rate-limits per session', async () => {
    await app.close();
    gw = await createTestGateway({ now: () => clock, limits: { reads: 2, writes: 1, sessions: 10 } });
    app = buildServer(gw.deps);
    const token = await analyst();
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(token) })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
    const other = await gw.mint('acme', 'bob', 'analyst', ALL_TEST_ELEMENTS);
    expect((await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(other) })).statusCode).toBe(200);
  });
});

describe('CORS', () => {
  const preflight = (url: string, origin: string) =>
    app.inject({ method: 'OPTIONS', url, headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } });
  it('lets allowed origins call element endpoints, never vendor endpoints', async () => {
    expect((await preflight('/v1/actions', 'http://elements.test')).headers['access-control-allow-origin']).toBe('http://elements.test');
    expect((await preflight('/v1/actions', 'https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
    expect((await preflight('/v1/sessions', 'http://elements.test')).headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('actions: deny by default, policy decides', () => {
  it('blocked: an analyst may not revoke sessions; nothing reaches the upstream', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/actions', headers: auth(await analyst()), payload: { upstream: 'halvard', operationId: 'revokeUserSessions', params: { id: 'usr_1' } } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'blocked', decision: 'block', rule: 'manifest:halvard.users@1.0.0#action:revokeUserSessions:requesters' });
    expect(gw.upstream.calls).toEqual([]);
    expect((await auditOf(TEST_IDS.acme)).at(-1)).toMatchObject({ action: 'action.blocked', decision: 'block', rule: 'manifest:halvard.users@1.0.0#action:revokeUserSessions:requesters' });
  });
  it('allowed: resolving an alert runs at once', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/actions', headers: auth(await analyst()), payload: { upstream: 'halvard', operationId: 'resolveAlert', params: { id: 'alr_1' }, body: { resolution_note: 'benign' } } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ decision: 'allow', result: { ok: true } });
    expect(gw.upstream.calls).toEqual([{ method: 'POST', path: '/alerts/alr_1/resolve', org: 'acme', body: { resolution_note: 'benign' } }]);
  });
  it('approval: isolating a host creates a pending request and runs nothing', async () => {
    const res = await isolate(await analyst());
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ decision: 'approval', approval: { status: 'pending', label: 'Isolate host', approvers: ['soc-lead'], requestedBy: { userId: 'ana' } } });
    expect(res.json()).not.toHaveProperty('approval.signature');
    expect(gw.upstream.calls).toEqual([]);
  });
  it('validates operation, parameters and body against the spec', async () => {
    const token = await analyst();
    const post = (payload: unknown) => app.inject({ method: 'POST', url: '/v1/actions', headers: auth(token), payload: payload as Record<string, unknown> });
    expect((await post({ upstream: 'halvard', operationId: 'dropDatabase' })).statusCode).toBe(404);
    expect((await post({ upstream: 'halvard', operationId: 'isolateHost', params: { id: '../users' } })).statusCode).toBe(400);
    expect((await post({ upstream: 'halvard', operationId: 'isolateHost', params: {} })).statusCode).toBe(400);
    expect((await post({ upstream: 'halvard', operationId: 'isolateHost', params: { id: 'hst_a1' }, body: { reason: 'x', admin: true } })).statusCode).toBe(400);
    expect((await post({ upstream: 'halvard', operationId: 'isolateHost', params: { id: 'hst_a1' }, body: [1] })).statusCode).toBe(400);
    expect(gw.upstream.calls).toEqual([]);
  });
});

describe('action states', () => {
  it('tells each element what its buttons will do for this session, by the same policy', async () => {
    const states = async (token: string) => (await app.inject({ method: 'GET', url: '/v1/actions', headers: auth(token) })).json<{ actions: { operationId: string; decision: string }[] }>().actions;
    const byOp = (list: { operationId: string; decision: string }[]) => Object.fromEntries(list.map((a) => [a.operationId, a.decision]));
    expect(byOp(await states(await analyst()))).toEqual({ isolateHost: 'approval', releaseHost: 'approval', resolveAlert: 'allow', revokeUserSessions: 'block' });
    expect(byOp(await states(await lead()))).toMatchObject({ revokeUserSessions: 'approval' });
    expect(byOp(await states(await gw.mint('acme', 'ana', 'analyst', ['halvard.alerts'])))).toEqual({ resolveAlert: 'allow' });
  });
});

describe('approvals', () => {
  it('requested → pending → approved → executed, exactly once, with every step in a verifying audit chain', async () => {
    const id = (await isolate(await analyst())).json<{ approval: { id: string } }>().approval.id;
    const samToken = await lead();
    const pending = await app.inject({ method: 'GET', url: '/v1/approvals?status=pending', headers: auth(samToken) });
    expect(pending.json<{ approvals: { id: string; canDecide: boolean }[] }>().approvals).toEqual([expect.objectContaining({ id, canDecide: true })]);

    const ok = await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: auth(samToken), payload: { note: 'confirmed C2' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ approval: { status: 'executed', decidedBy: { userId: 'sam' }, result: { ok: true } }, result: { body: { status: 'isolated' } } });
    expect(gw.upstream.calls).toEqual([{ method: 'POST', path: '/hosts/hst_a1/isolate', org: 'acme', body: { reason: 'beaconing to a known C2' } }]);

    const again = await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: auth(samToken) });
    expect(again.statusCode).toBe(409);
    expect(gw.upstream.calls).toHaveLength(1);

    const actions = (await auditOf(TEST_IDS.acme)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['action.requested', 'approval.approved', 'action.executed']));
    expect(actions.indexOf('action.requested')).toBeLessThan(actions.indexOf('approval.approved'));
    expect(actions.indexOf('approval.approved')).toBeLessThan(actions.indexOf('action.executed'));
    const verify = await app.inject({ method: 'GET', url: '/v1/audit/verify', headers: auth(samToken) });
    expect(verify.json()).toMatchObject({ ok: true, count: actions.length });
  });
  it('refuses self-approval and non-approver roles, and logs each refusal', async () => {
    const anaToken = await analyst();
    const id = (await isolate(anaToken)).json<{ approval: { id: string } }>().approval.id;
    const self = await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: auth(anaToken) });
    expect(self.statusCode).toBe(403);
    expect(self.json()).toMatchObject({ rule: 'approval:no-self-approval' });
    const anaLead = await gw.mint('acme', 'ana', 'soc-lead', ALL_TEST_ELEMENTS);
    expect((await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: auth(anaLead) })).json()).toMatchObject({ rule: 'approval:no-self-approval' });
    const bob = await gw.mint('acme', 'bob', 'analyst', ALL_TEST_ELEMENTS);
    expect((await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: auth(bob) })).statusCode).toBe(403);
    expect(gw.upstream.calls).toEqual([]);
    expect((await auditOf(TEST_IDS.acme)).filter((e) => e.action === 'approval.approve.refused').map((e) => e.rule)).toEqual([
      'approval:no-self-approval', 'approval:no-self-approval', 'approval:role-not-approver',
    ]);
  });
  it('rejects without running, and expires after the policy TTL', async () => {
    const samToken = await lead();
    const id1 = (await isolate(await analyst())).json<{ approval: { id: string } }>().approval.id;
    expect((await app.inject({ method: 'POST', url: `/v1/approvals/${id1}/reject`, headers: auth(samToken), payload: { note: 'false positive' } })).json()).toMatchObject({ approval: { status: 'rejected' } });
    const id2 = (await isolate(await analyst(), 'hst_a2')).json<{ approval: { id: string } }>().approval.id;
    clock += 25 * 3_600_000;
    const late = await app.inject({ method: 'POST', url: `/v1/approvals/${id2}/approve`, headers: auth(await lead()) });
    expect(late.statusCode).toBe(410);
    expect((await gw.store.getApproval(TEST_IDS.acme, id2))?.status).toBe('expired');
    expect(gw.upstream.calls).toEqual([]);
  });
  it('does not run a request that was changed in the database after it was approved', async () => {
    await app.close();
    gw = await createTestGateway({ now: () => clock });
    const store = gw.store;
    const original = store.getApproval.bind(store);
    store.getApproval = async (t: string, id: string): Promise<Approval | undefined> => {
      const a = await original(t, id);
      // An attacker with database access retargets the approved isolation at the domain controller.
      return a?.status === 'approved' ? { ...a, pathParams: { id: 'hst_a2' } } : a;
    };
    app = buildServer(gw.deps);
    const id = (await isolate(await analyst())).json<{ approval: { id: string } }>().approval.id;
    const res = await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: auth(await lead()) });
    expect(res.statusCode).toBe(409);
    expect(gw.upstream.calls).toEqual([]);
    expect((await auditOf(TEST_IDS.acme)).at(-1)).toMatchObject({ action: 'action.refused', rule: 'approval:signature-invalid' });
  });
});

describe('audit log', () => {
  it('is readable by audit readers only', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/audit', headers: auth(await lead()) })).statusCode).toBe(200);
    const res = await app.inject({ method: 'GET', url: '/v1/audit', headers: auth(await analyst()) });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ rule: 'policy:audit-readers' });
  });
  it('detects a tampered entry', async () => {
    await isolate(await analyst());
    await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(await analyst()) });
    const samToken = await lead();
    expect((await app.inject({ method: 'GET', url: '/v1/audit/verify', headers: auth(samToken) })).json()).toMatchObject({ ok: true });
    // Someone with database access rewrites who requested the isolation.
    const requested = (await auditOf(TEST_IDS.acme)).find((e) => e.action === 'action.requested');
    gw.store.tamperAudit(TEST_IDS.acme, requested?.seq ?? 0, (e) => ({ ...e, actor: { type: 'user', id: 'someone-else', role: 'analyst' } }));
    const verdict = (await app.inject({ method: 'GET', url: '/v1/audit/verify', headers: auth(samToken) })).json();
    expect(verdict).toMatchObject({ ok: false, brokenAt: requested?.seq, reason: 'entry content does not match its hash' });
  });
});
