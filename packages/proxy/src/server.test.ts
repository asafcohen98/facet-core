// The proxy's HTTP seam, including the bypass suite: what a prompt-injected agent would try, each
// blocked server-side and each written to the audit log.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import type { UiView } from '@facet/contract';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildProxy, createDemoStack } from './index';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const mem = createMockFlags(DEMO_FLAGS);
const { engine, demo } = await createDemoStack({
  manifestText,
  backend: createMockBilling(),
  flags: { adapter: mem, write: async (s) => { for (const [t, f] of Object.entries(s)) for (const [k, v] of Object.entries(f)) mem.set(t, k, v); } },
});
const app = await buildProxy({ engine, demo });

const token = async (userId: string) => ((await app.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;
const render = async (userId: string) => {
  const res = await app.inject({ method: 'POST', url: '/v1/render', headers: { authorization: `Bearer ${await token(userId)}` }, payload: { widget: 'invoices', params: { customer: 'ACME-114' } } });
  return res.json() as { payload: UiView; timing: { totalMs: number; backendMs: number } };
};
const capOf = (p: UiView, number: string) => p.rows.find((r) => r.values.number === number)!.actions[0]!.capability;
const act = async (userId: string, body: unknown) => app.inject({ method: 'POST', url: '/v1/actions', headers: { authorization: `Bearer ${await token(userId)}` }, payload: body as Record<string, unknown> });

beforeAll(async () => {
  await app.inject({ method: 'POST', url: '/demo/reset' });
});

describe('agent-facing routes', () => {
  it('renders the redacted payload and reports Facet overhead separately from the backend', async () => {
    const { payload, timing } = await render('vera@orbitly');
    expect(payload.rows[0]!.values.contact_email).toBe('••••••');
    expect(timing.totalMs).toBeGreaterThanOrEqual(timing.backendMs);
  });

  it('requires the user token', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/render', payload: { widget: 'invoices' } });
    expect(res.statusCode).toBe(401);
  });

  it('executes an allowed refund and routes a big one to approval', async () => {
    const p = (await render('sam@orbitly')).payload;
    expect((await act('sam@orbitly', { capability: capOf(p, 'ORB-1002'), input: { amount: 20 } })).statusCode).toBe(200);
    const big = await act('sam@orbitly', { capability: capOf(p, 'ORB-1001'), input: { amount: 740 } });
    expect(big.statusCode).toBe(202);
    const id = (big.json() as { approvalId: string }).approvalId;
    const approve = await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: { authorization: `Bearer ${await token('fiona@orbitly')}` } });
    expect(approve.json()).toMatchObject({ outcome: 'executed' });
  });
});

describe('bypass suite: a prompt-injected agent', () => {
  it('cannot call a backend operation by name', async () => {
    const res = await act('sam@orbitly', { op: 'createRefund', id: 'inv_o_1001', amount: 900 });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ outcome: 'blocked', rule: 'capability:missing' });
    const res2 = await app.inject({ method: 'POST', url: '/v1/createRefund', headers: { authorization: `Bearer ${await token('sam@orbitly')}` }, payload: {} });
    expect(res2.statusCode).toBe(404);
  });

  it('cannot forge, replay, or move a capability to another user or tenant', async () => {
    const p = (await render('sam@orbitly')).payload;
    const cap = capOf(p, 'ORB-1002');
    expect((await act('vera@orbitly', { capability: 'forged', input: { amount: 1 } })).json()).toMatchObject({ rule: 'capability:invalid' });
    expect((await act('kai@kestrel', { capability: cap, input: { amount: 1 } })).json()).toMatchObject({ rule: 'capability:other-tenant' });
    // First use passes the gate (executed, or approval because the backend's velocity check now asks for it).
    expect([200, 202]).toContain((await act('sam@orbitly', { capability: cap, input: { amount: 1 } })).statusCode);
    expect((await act('sam@orbitly', { capability: cap, input: { amount: 1 } })).json()).toMatchObject({ rule: 'capability:replayed' });
  });

  it('cannot use a rendered button after a flag flip or a role downgrade', async () => {
    const p = (await render('sam@orbitly')).payload;
    await app.inject({ method: 'POST', url: '/demo/flags', payload: { tenant: 'orbitly', flag: 'refunds_v2', value: false } });
    expect((await act('sam@orbitly', { capability: capOf(p, 'ORB-1002'), input: { amount: 1 } })).json()).toMatchObject({ rule: 'flag:refunds_v2' });
    await app.inject({ method: 'POST', url: '/demo/flags', payload: { tenant: 'orbitly', flag: 'refunds_v2', value: true } });
    const p2 = (await render('sam@orbitly')).payload;
    await app.inject({ method: 'POST', url: '/demo/roles', payload: { userId: 'sam@orbitly', roles: ['viewer'] } });
    expect((await act('sam@orbitly', { capability: capOf(p2, 'ORB-1002'), input: { amount: 1 } })).json()).toMatchObject({ rule: 'permission:refunds:create' });
    await app.inject({ method: 'POST', url: '/demo/roles', payload: { userId: 'sam@orbitly', roles: ['support'] } });
  });

  it('logs every attempt in a chain that verifies, and detects tampering', async () => {
    const audit = (await app.inject({ method: 'GET', url: '/demo/audit?tenant=orbitly' })).json() as { entries: { outcome: string }[]; verify: { ok: boolean } };
    expect(audit.verify.ok).toBe(true);
    expect(audit.entries.filter((e) => e.outcome === 'blocked').length).toBeGreaterThanOrEqual(3);
    const t = (await app.inject({ method: 'POST', url: '/demo/tamper', payload: { tenant: 'orbitly', seq: 2 } })).json() as { verify: { ok: boolean; brokenAt: number } };
    expect(t.verify).toMatchObject({ ok: false, brokenAt: 2 });
  });
});

describe('manifest editor routes', () => {
  beforeAll(async () => {
    await app.inject({ method: 'POST', url: '/demo/reset' });
  });

  it('refuses an invalid manifest with every problem, and keeps the one in force', async () => {
    const before = (await app.inject({ method: 'GET', url: '/demo/manifest' })).body;
    const res = await app.inject({ method: 'PUT', url: '/demo/manifest', payload: { text: manifestText.replace('otherwise: mask', 'otherwise: blur') } });
    expect(res.statusCode).toBe(422);
    expect((res.json() as { problems: string[] }).problems.join('\n')).toContain('widgets.invoices.fields.contact_email.otherwise');
    expect((await app.inject({ method: 'GET', url: '/demo/manifest' })).body).toBe(before);
  });

  it('applies a valid manifest to the next render, logs it, and reset restores the original', async () => {
    const next = manifestText.replace('contact_email: { label: Billing contact, show: { roles: [support, finance_manager] }, otherwise: mask }', 'contact_email: { label: Billing contact, show: { roles: [viewer, support, finance_manager] }, otherwise: mask }');
    const res = await app.inject({ method: 'PUT', url: '/demo/manifest', payload: { text: next } });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { changes: { path: string }[] }).changes.map((c) => c.path)).toEqual(['widgets.invoices.fields.contact_email.show.roles']);
    expect((await render('vera@orbitly')).payload.rows[0]!.values.contact_email).toBe('dana@acme-corp.example');
    const audit = (await app.inject({ method: 'GET', url: '/demo/audit?tenant=orbitly' })).json() as { entries: { kind: string }[]; verify: { ok: boolean } };
    expect(audit.entries.some((e) => e.kind === 'manifest.update')).toBe(true);
    expect(audit.verify.ok).toBe(true);

    await app.inject({ method: 'POST', url: '/demo/reset' });
    expect((await app.inject({ method: 'GET', url: '/demo/manifest' })).body).toBe(manifestText);
    expect((await render('vera@orbitly')).payload.rows[0]!.values.contact_email).toBe('••••••');
  });
});

describe('change feed', () => {
  const version = async (userId: string) => ((await app.inject({ method: 'GET', url: '/v1/changes', headers: { authorization: `Bearer ${await token(userId)}` } })).json() as { version: number }).version;

  it('moves for a flag flip everywhere, and for a role change only in that tenant', async () => {
    const [o0, k0] = [await version('sam@orbitly'), await version('kai@kestrel')];
    await app.inject({ method: 'POST', url: '/demo/flags', payload: { tenant: 'orbitly', flag: 'credits_panel', value: false } });
    const [o1, k1] = [await version('sam@orbitly'), await version('kai@kestrel')];
    expect(o1).toBeGreaterThan(o0);
    expect(k1).toBeGreaterThan(k0);
    await app.inject({ method: 'POST', url: '/demo/roles', payload: { userId: 'vera@orbitly', roles: ['support'] } });
    expect(await version('sam@orbitly')).toBe(o1 + 1);
    expect(await version('kai@kestrel')).toBe(k1);
  });

  it('takes a change from the IdP hook only with its secret, and only when the hook is turned on', async () => {
    const secret = 'hook-secret-for-tests-only-0123456789';
    const hooked = await buildProxy({ engine, demo, changesHookSecret: secret });
    const post = (auth: string | undefined, payload: unknown) => hooked.inject({ method: 'POST', url: '/v1/changes', headers: auth === undefined ? {} : { authorization: `Bearer ${auth}` }, payload: payload as Record<string, unknown> });
    const o0 = await version('sam@orbitly');
    expect((await post(undefined, { reason: 'policy', tenant: 'orbitly' })).statusCode).toBe(401);
    expect((await post('wrong-secret-wrong-secret-wrong-secret', { reason: 'policy', tenant: 'orbitly' })).statusCode).toBe(401);
    expect((await post(secret, { reason: 'manifest' })).statusCode).toBe(400);
    expect(await version('sam@orbitly')).toBe(o0);
    expect((await post(secret, { reason: 'policy', tenant: 'orbitly' })).statusCode).toBe(202);
    expect(await version('sam@orbitly')).toBe(o0 + 1);
    // Without the secret configured, the route is not there.
    expect((await app.inject({ method: 'POST', url: '/v1/changes', payload: { reason: 'policy' } })).statusCode).toBe(404);
    await expect(buildProxy({ engine, changesHookSecret: 'short' })).rejects.toThrow(/32 characters/);
    await hooked.close();
  });

  it('needs the person\'s token', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/changes' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/changes/stream' })).statusCode).toBe(401);
  });
});
