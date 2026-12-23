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
const { engine, demo, governance, adminReads, latency, widgetChecks } = await createDemoStack({
  manifestText,
  backend: createMockBilling(),
  flags: { adapter: mem, write: async (s) => { for (const [t, f] of Object.entries(s)) for (const [k, v] of Object.entries(f)) mem.set(t, k, v); } },
});
const app = await buildProxy({ engine, demo, governance, adminReads, latency, widgetChecks });

const token = async (userId: string) => ((await app.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;
const render = async (userId: string) => {
  const res = await app.inject({ method: 'POST', url: '/v1/render', headers: { authorization: `Bearer ${await token(userId)}` }, payload: { widget: 'invoices', params: { customer: 'LUMEN-114' } } });
  return res.json() as { payload: UiView; timing: { totalMs: number; backendMs: number } };
};
const capOf = (p: UiView, number: string) => p.rows.find((r) => r.values.number === number)!.actions[0]!.capability;
const act = async (userId: string, body: unknown) => app.inject({ method: 'POST', url: '/v1/actions', headers: { authorization: `Bearer ${await token(userId)}` }, payload: body as Record<string, unknown> });

beforeAll(async () => {
  await app.inject({ method: 'POST', url: '/demo/reset' });
});

describe('agent-facing routes', () => {
  it('renders the redacted payload and reports Facet overhead separately from the backend', async () => {
    const { payload, timing } = await render('vera@northwind');
    expect(payload.rows[0]!.values.contact_email).toBe('••••••');
    expect(timing.totalMs).toBeGreaterThanOrEqual(timing.backendMs);
  });

  it('requires the user token', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/render', payload: { widget: 'invoices' } });
    expect(res.statusCode).toBe(401);
  });

  it('executes an allowed refund and routes a big one to approval', async () => {
    const p = (await render('sam@northwind')).payload;
    expect((await act('sam@northwind', { capability: capOf(p, 'NW-1002'), input: { amount: 20 } })).statusCode).toBe(200);
    const big = await act('sam@northwind', { capability: capOf(p, 'NW-1001'), input: { amount: 740 } });
    expect(big.statusCode).toBe(202);
    const id = (big.json() as { approvalId: string }).approvalId;
    const approve = await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: { authorization: `Bearer ${await token('fiona@northwind')}` } });
    expect(approve.json()).toMatchObject({ outcome: 'executed' });
  });
});

describe('bypass suite: a prompt-injected agent', () => {
  it('cannot call a backend operation by name', async () => {
    const res = await act('sam@northwind', { op: 'createRefund', id: 'inv_o_1001', amount: 900 });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ outcome: 'blocked', rule: 'capability:missing' });
    const res2 = await app.inject({ method: 'POST', url: '/v1/createRefund', headers: { authorization: `Bearer ${await token('sam@northwind')}` }, payload: {} });
    expect(res2.statusCode).toBe(404);
  });

  it('cannot forge, replay, or move a capability to another user or tenant', async () => {
    const p = (await render('sam@northwind')).payload;
    const cap = capOf(p, 'NW-1002');
    expect((await act('vera@northwind', { capability: 'forged', input: { amount: 1 } })).json()).toMatchObject({ rule: 'capability:invalid' });
    expect((await act('kai@globex', { capability: cap, input: { amount: 1 } })).json()).toMatchObject({ rule: 'capability:other-tenant' });
    // First use passes the gate (executed, or approval because the backend's velocity check now asks for it).
    expect([200, 202]).toContain((await act('sam@northwind', { capability: cap, input: { amount: 1 } })).statusCode);
    expect((await act('sam@northwind', { capability: cap, input: { amount: 1 } })).json()).toMatchObject({ rule: 'capability:replayed' });
  });

  it('cannot use a rendered button after a flag flip or a role downgrade', async () => {
    const p = (await render('sam@northwind')).payload;
    await app.inject({ method: 'POST', url: '/demo/flags', payload: { tenant: 'northwind', flag: 'refunds_v2', value: false } });
    expect((await act('sam@northwind', { capability: capOf(p, 'NW-1002'), input: { amount: 1 } })).json()).toMatchObject({ rule: 'flag:refunds_v2' });
    await app.inject({ method: 'POST', url: '/demo/flags', payload: { tenant: 'northwind', flag: 'refunds_v2', value: true } });
    const p2 = (await render('sam@northwind')).payload;
    await app.inject({ method: 'POST', url: '/demo/roles', payload: { userId: 'sam@northwind', roles: ['viewer'] } });
    expect((await act('sam@northwind', { capability: capOf(p2, 'NW-1002'), input: { amount: 1 } })).json()).toMatchObject({ rule: 'permission:refunds:create' });
    await app.inject({ method: 'POST', url: '/demo/roles', payload: { userId: 'sam@northwind', roles: ['support'] } });
  });

  it('logs every attempt in a chain that verifies, and detects tampering', async () => {
    const audit = (await app.inject({ method: 'GET', url: '/demo/audit?tenant=northwind' })).json() as { entries: { outcome: string }[]; verify: { ok: boolean } };
    expect(audit.verify.ok).toBe(true);
    expect(audit.entries.filter((e) => e.outcome === 'blocked').length).toBeGreaterThanOrEqual(3);
    const t = (await app.inject({ method: 'POST', url: '/demo/tamper', payload: { tenant: 'northwind', seq: 2 } })).json() as { verify: { ok: boolean; brokenAt: number } };
    expect(t.verify).toMatchObject({ ok: false, brokenAt: 2 });
  });
});

describe('manifest governance routes', () => {
  beforeAll(async () => {
    await app.inject({ method: 'POST', url: '/demo/reset' });
  });
  const admin = async (method: 'GET' | 'POST', url: string, userId: string, payload?: unknown) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${await token(userId)}` }, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
  const viewerSeesContact = manifestText.replace('contact_email: { label: Billing contact, show: { roles: [support, finance_manager] }, otherwise: mask }', 'contact_email: { label: Billing contact, show: { roles: [viewer, support, finance_manager] }, otherwise: mask }');

  it('refuses an invalid manifest with every problem, and anyone without the permission', async () => {
    const bad = await admin('POST', '/v1/admin/manifest/proposals', 'ada@acme', { text: manifestText.replace('otherwise: mask', 'otherwise: blur') });
    expect(bad.statusCode).toBe(422);
    expect((bad.json() as { problems: string[] }).problems.join('\n')).toContain('widgets.invoices.fields.contact_email.otherwise');
    expect((await admin('POST', '/v1/admin/manifest/proposals', 'fiona@northwind', { text: viewerSeesContact })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/manifest' })).statusCode).toBe(401);
    // The old direct route is gone.
    expect((await app.inject({ method: 'PUT', url: '/demo/manifest', payload: { text: viewerSeesContact } })).statusCode).toBe(404);
  });

  it('applies a proposal only when the other operator approves it, logs it, rolls back, and reset restores the original', async () => {
    const p = await admin('POST', '/v1/admin/manifest/proposals', 'ada@acme', { text: viewerSeesContact, note: 'Viewers handle billing questions now.' });
    expect(p.statusCode).toBe(201);
    const proposal = p.json() as { id: string; hash: string; changes: { path: string }[] };
    expect(proposal.changes.map((c) => c.path)).toEqual(['widgets.invoices.fields.contact_email.show.roles']);
    expect((await render('vera@northwind')).payload.rows[0]!.values.contact_email).toBe('••••••');

    const self = await admin('POST', `/v1/admin/manifest/proposals/${proposal.id}/approve`, 'ada@acme');
    expect(self.statusCode).toBe(403);
    expect((self.json() as { error: string }).error).toBe('Someone else has to approve a change you proposed.');
    expect((await admin('POST', `/v1/admin/manifest/proposals/${proposal.id}/approve`, 'lin@acme')).statusCode).toBe(200);
    expect((await render('vera@northwind')).payload.rows[0]!.values.contact_email).toBe('dana@lumen.example');
    expect((await app.inject({ method: 'GET', url: '/demo/manifest' })).body).toBe(viewerSeesContact);
    const audit = (await app.inject({ method: 'GET', url: '/demo/audit?tenant=northwind' })).json() as { entries: { kind: string; actor: { userId: string } }[]; verify: { ok: boolean } };
    expect(audit.entries.some((e) => e.kind === 'manifest.update' && e.actor.userId === 'lin@acme')).toBe(true);
    expect(audit.verify.ok).toBe(true);

    const list = (await admin('GET', '/v1/admin/manifest', 'lin@acme')).json() as { current: string; versions: { hash: string; via: string }[] };
    expect(list.current).toBe(proposal.hash);
    expect(list.versions.map((v) => v.via)).toEqual(['approved', 'initial']);
    expect((await admin('GET', `/v1/admin/manifest/versions/${proposal.hash}`, 'lin@acme')).body).toBe(viewerSeesContact);
    expect((await admin('POST', '/v1/admin/manifest/rollback', 'lin@acme', { hash: list.versions[1]!.hash })).statusCode).toBe(200);
    expect((await render('vera@northwind')).payload.rows[0]!.values.contact_email).toBe('••••••');

    await admin('POST', '/v1/admin/manifest/rollback', 'lin@acme', { hash: proposal.hash });
    await app.inject({ method: 'POST', url: '/demo/reset' });
    expect((await app.inject({ method: 'GET', url: '/demo/manifest' })).body).toBe(manifestText);
    expect((await render('vera@northwind')).payload.rows[0]!.values.contact_email).toBe('••••••');
  });
});

describe('change feed', () => {
  const version = async (userId: string) => ((await app.inject({ method: 'GET', url: '/v1/changes', headers: { authorization: `Bearer ${await token(userId)}` } })).json() as { version: number }).version;

  it('moves for a flag flip everywhere, and for a role change only in that tenant', async () => {
    const [o0, k0] = [await version('sam@northwind'), await version('kai@globex')];
    await app.inject({ method: 'POST', url: '/demo/flags', payload: { tenant: 'northwind', flag: 'credits_panel', value: false } });
    const [o1, k1] = [await version('sam@northwind'), await version('kai@globex')];
    expect(o1).toBeGreaterThan(o0);
    expect(k1).toBeGreaterThan(k0);
    await app.inject({ method: 'POST', url: '/demo/roles', payload: { userId: 'vera@northwind', roles: ['support'] } });
    expect(await version('sam@northwind')).toBe(o1 + 1);
    expect(await version('kai@globex')).toBe(k1);
  });

  it('takes a change from the IdP hook only with its secret, and only when the hook is turned on', async () => {
    const secret = 'hook-secret-for-tests-only-0123456789';
    const hooked = await buildProxy({ engine, demo, changesHookSecret: secret });
    const post = (auth: string | undefined, payload: unknown) => hooked.inject({ method: 'POST', url: '/v1/changes', headers: auth === undefined ? {} : { authorization: `Bearer ${auth}` }, payload: payload as Record<string, unknown> });
    const o0 = await version('sam@northwind');
    expect((await post(undefined, { reason: 'policy', tenant: 'northwind' })).statusCode).toBe(401);
    expect((await post('wrong-secret-wrong-secret-wrong-secret', { reason: 'policy', tenant: 'northwind' })).statusCode).toBe(401);
    expect((await post(secret, { reason: 'manifest' })).statusCode).toBe(400);
    expect(await version('sam@northwind')).toBe(o0);
    expect((await post(secret, { reason: 'policy', tenant: 'northwind' })).statusCode).toBe(202);
    expect(await version('sam@northwind')).toBe(o0 + 1);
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

describe('widget checks', () => {
  const report = {
    widget: 'Watchpost alerts', bytes: 210_000, router: 'react-router', rendered: { text: 400, errors: [] },
    calls: [{ call: 'GET /v1/teams/northwind/alerts.csv', usedBy: [], answer: 'unmapped', status: 404 }],
    buttons: [{ label: 'Export CSV', calls: ['GET /v1/teams/northwind/alerts.csv'], errors: [], blocked: [] }],
    blocked: [], escaped: [], hostUse: [],
    findings: [{ level: 'fail', area: 'button', message: '"Export CSV" will not work inside an agent.' }],
    passed: true, extra: 'dropped',
  };
  const send = async (userId: string, payload: unknown) =>
    app.inject({ method: 'POST', url: '/v1/admin/widget-checks', headers: { authorization: `Bearer ${await token(userId)}` }, payload: payload as Record<string, unknown> });
  const list = async (userId: string) => app.inject({ method: 'GET', url: '/v1/admin/widget-checks', headers: { authorization: `Bearer ${await token(userId)}` } });

  it('takes a check from someone who ships widgets and shows it to the vendor\'s staff, with the verdict from its findings', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/admin/widget-checks', payload: { report } })).statusCode).toBe(401);
    expect((await send('fiona@northwind', { report })).statusCode).toBe(403);
    expect((await send('ada@acme', { report: { ...report, findings: undefined } })).statusCode).toBe(400);
    const r = await send('ada@acme', { report, source: 'CI main@f07abf1' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ passed: false });
    expect((await list('fiona@northwind')).statusCode).toBe(403);
    const l = (await list('lin@acme')).json() as { widgets: { widget: string; latest: { by: string; source: string; report: Record<string, unknown> } }[] };
    const w = l.widgets.find((x) => x.widget === 'Watchpost alerts');
    expect(w?.latest).toMatchObject({ by: 'ada@acme', source: 'CI main@f07abf1', report: { passed: false } });
    expect(w?.latest.report).not.toHaveProperty('extra');
  });
});

describe('admin console reads', () => {
  const get = async (userId: string, url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${await token(userId)}` } });

  it('tells the console who signed in and what they may do', async () => {
    expect((await get('fiona@northwind', '/v1/admin/me')).json()).toMatchObject({ tenantId: 'northwind', can: { readAudit: true, readAllTenants: false, readUsage: true, propose: false }, tenants: ['northwind'] });
    const ada = (await get('ada@acme', '/v1/admin/me')).json() as { can: Record<string, boolean>; tenants: string[] };
    expect(ada.can).toMatchObject({ readAudit: false, readAllTenants: false, readUsage: true, propose: true });
    expect(ada.tenants).toEqual(expect.arrayContaining(['northwind', 'globex']));
    expect(ada.tenants).not.toContain('_cordon');
    expect((await get('vera@northwind', '/v1/admin/me')).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/me' })).statusCode).toBe(401);
  });

  it('shows the vendor\'s staff each customer\'s counts, never its entries, payloads or export', async () => {
    const o = await get('ada@acme', '/v1/admin/overview?tenant=northwind');
    expect(o.statusCode).toBe(200);
    expect(o.json()).toMatchObject({ tenant: 'northwind', totals: expect.any(Object) as unknown });
    expect((await get('ada@acme', '/v1/admin/health')).statusCode).toBe(200);
    expect((await get('ada@acme', '/v1/admin/audit?tenant=northwind')).statusCode).toBe(403);
    expect((await get('ada@acme', '/v1/admin/audit/1/snapshot?tenant=northwind')).statusCode).toBe(403);
    expect((await get('ada@acme', '/v1/admin/audit/export?tenant=northwind&format=csv')).statusCode).toBe(403);
    // The customer's own finance manager reads it, for their company only.
    expect((await get('fiona@northwind', '/v1/admin/audit')).statusCode).toBe(200);
    expect((await get('fiona@northwind', '/v1/admin/audit?tenant=globex')).statusCode).toBe(403);
  });

  it('exports a tenant\'s whole log as NDJSON ending in a signed chain head, or CSV, and logs the export', async () => {
    const nd = await get('fiona@northwind', '/v1/admin/audit/export?format=ndjson');
    expect(nd.statusCode).toBe(200);
    expect(nd.headers['content-disposition']).toMatch(/attachment; filename="cordon-activity-northwind-.*\.ndjson"/);
    const lines = nd.body.trim().split('\n').map((l) => JSON.parse(l) as { type: string; signature?: string; hash?: string; count?: number });
    const head = lines.at(-1)!;
    expect(head).toMatchObject({ type: 'chain-head', tenant: 'northwind', verified: true });
    expect(head.count).toBe(lines.length - 1);
    expect(head.signature?.split('.')).toHaveLength(3);
    expect(nd.headers['x-cordon-chain-head']).toBe(head.hash);
    const csv = await get('fiona@northwind', '/v1/admin/audit/export?format=csv');
    expect(csv.body.split('\r\n')[0]).toBe('seq,at,user,agent,roles,kind,widget,action,recordId,outcome,rule,reason,surface,requestId,prevHash,hash');
    const log = (await get('fiona@northwind', '/v1/admin/audit')).json() as { entries: { kind: string }[] };
    expect(log.entries[0]!.kind).toBe('audit.export');
    expect((await get('fiona@northwind', '/v1/admin/audit/export?tenant=globex')).statusCode).toBe(403);
    expect((await get('vera@northwind', '/v1/admin/audit/export')).statusCode).toBe(403);
  });

  it('reads a tenant\'s own log, newest first and verified, and nobody else\'s', async () => {
    for (let i = 0; i < 3; i += 1) await render('sam@northwind');
    const page = (await get('fiona@northwind', '/v1/admin/audit?limit=2')).json() as { tenant: string; entries: { seq: number }[]; total: number; verify: { ok: boolean }; nextBefore?: number };
    expect(page.tenant).toBe('northwind');
    expect(page.entries).toHaveLength(2);
    expect(page.entries[0]!.seq).toBeGreaterThan(page.entries[1]!.seq);
    expect(page.verify.ok).toBe(true);
    expect(page.nextBefore).toBe(page.entries[1]!.seq);
    const older = (await get('fiona@northwind', `/v1/admin/audit?limit=2&before=${String(page.nextBefore)}`)).json() as { entries: { seq: number }[] };
    expect(older.entries[0]!.seq).toBeLessThan(page.nextBefore!);
    expect((await get('fiona@northwind', '/v1/admin/audit?tenant=globex')).statusCode).toBe(403);
    expect((await get('sam@northwind', '/v1/admin/audit')).statusCode).toBe(403);
    expect((await get('ada@acme', '/v1/admin/audit?tenant=globex')).statusCode).toBe(403);
    expect((await get('fiona@northwind', '/v1/admin/audit?tenant=bad%20tenant')).statusCode).toBe(400);
  });

  it('shows what a person saw, and writes that it was opened', async () => {
    await render('sam@northwind');
    const page = (await get('fiona@northwind', '/v1/admin/audit')).json() as { entries: { seq: number; kind: string; snapshot?: string }[] };
    const shown = page.entries.find((e) => e.kind === 'render')!;
    const res = (await get('fiona@northwind', `/v1/admin/audit/${String(shown.seq)}/snapshot`)).json() as { entry: { seq: number }; payload: { widget: string }; purged: boolean };
    expect(res).toMatchObject({ entry: { seq: shown.seq }, payload: { widget: 'invoices' }, purged: false });
    const after = (await get('fiona@northwind', '/v1/admin/audit?limit=1')).json() as { entries: { kind: string; outcome: string; actor: { userId: string }; context: { seq: number } }[] };
    expect(after.entries[0]).toMatchObject({ kind: 'audit.snapshot.view', outcome: 'viewed', actor: { userId: 'fiona@northwind' }, context: { seq: shown.seq } });
    expect((await get('fiona@northwind', '/v1/admin/audit/999999/snapshot')).statusCode).toBe(404);
    expect((await get('kate@globex', `/v1/admin/audit/${String(shown.seq)}/snapshot?tenant=northwind`)).statusCode).toBe(403);
  });

  it('sums up the pilot for a tenant: screens, blocks by rule, people and Cordon\'s own time', async () => {
    await render('sam@northwind');
    await act('sam@northwind', { op: 'createRefund', id: 'inv_o_1001', amount: 900 });
    const o = (await get('fiona@northwind', '/v1/admin/overview')).json() as {
      tenant: string; totals: { screens: number; blocked: number; people: number }; topBlocks: { rule: string; count: number }[]; surfaces: Record<string, number>; latency?: { count: number; p95: number }; verify: { ok: boolean };
    };
    expect(o.tenant).toBe('northwind');
    expect(o.totals.screens).toBeGreaterThan(0);
    expect(o.totals.blocked).toBeGreaterThan(0);
    expect(o.totals.people).toBeGreaterThan(0);
    expect(o.topBlocks[0]!.count).toBeGreaterThan(0);
    expect(o.latency!.count).toBeGreaterThan(0);
    expect(o.latency!.p95).toBeGreaterThanOrEqual(0);
    expect(o.verify.ok).toBe(true);
    expect((await get('fiona@northwind', '/v1/admin/overview?tenant=globex')).statusCode).toBe(403);
    expect((await get('sam@northwind', '/v1/admin/overview')).statusCode).toBe(403);
  });

  it('checks each part of the stack, and lists the rules in force by role', async () => {
    const h = (await get('fiona@northwind', '/v1/admin/health')).json() as { components: { id: string; status: string; detail: string }[] };
    expect(h.components.map((c) => c.id)).toEqual(['identity', 'policy', 'flags', 'backend', 'audit', 'single-use', 'keys']);
    expect(h.components.find((c) => c.id === 'keys')!.status).toBe('ok');
    expect(h.components.every((c) => c.detail.length > 0)).toBe(true);
    const p = (await get('fiona@northwind', '/v1/admin/policy')).json() as { roles: string[]; widgets: { id: string; fields: { key: string; roles?: string[] }[]; actions: { id: string; rules: { decision: string }[] }[] }[] };
    expect(p.roles).toEqual(expect.arrayContaining(['support', 'finance_manager']));
    const invoices = p.widgets.find((w) => w.id === 'invoices')!;
    expect(invoices.fields.find((f) => f.key === 'contact_email')!.roles).toEqual(expect.arrayContaining(['support']));
    expect(invoices.actions[0]!.rules.some((r) => r.decision === 'approval')).toBe(true);
    expect((await get('vera@northwind', '/v1/admin/health')).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/policy' })).statusCode).toBe(401);
  });
});
