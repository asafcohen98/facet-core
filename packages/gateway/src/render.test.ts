// M3b: render-time policy in the gateway. Every element passes policy before it renders, the data
// it returns is shaped by the same decision, and every decision is in the audit log with its rule.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AuditEntry } from './core/audit';
import { MASK } from './core/render';
import { buildServer } from './server';
import { ALL_TEST_ELEMENTS, TEST_IDS, createTestGateway, type TestGateway } from './testing';

let gw: TestGateway;
let app: FastifyInstance;
let clock: number;

beforeEach(async () => {
  clock = Date.parse('2026-12-17T10:00:00Z'); // a Thursday, 10:00 in London
  gw = await createTestGateway({ now: () => clock });
  app = buildServer(gw.deps);
  await app.ready();
});
afterEach(async () => app.close());

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const ref = (element: string, rule: string) => `manifest:${element}@1.0.0#${rule}`;
const auditOf = async (tenant: string): Promise<AuditEntry[]> => gw.store.listAudit(tenant, { limit: 1000 });
const last = async (tenant: string, action: string) => (await auditOf(tenant)).filter((e) => e.action === action).at(-1);
type Host = Record<string, unknown>;
const hostsOf = (body: unknown): Host[] => (body as { data: Host[] }).data;

const lead = () => gw.mint('acme', 'sam', 'soc-lead', ALL_TEST_ELEMENTS);
const partner = () => gw.mint('acme', 'max', 'mssp-partner', ALL_TEST_ELEMENTS);
/** Orion is on the Standard plan in the test gateway. */
const standardLead = () => gw.mint('orion', 'olga', 'soc-lead', ALL_TEST_ELEMENTS);

describe('render decision (/v1/elements)', () => {
  it('shows the full view to the customer’s own SOC lead, with the approved business context', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/elements/halvard.hosts', headers: auth(await lead()) });
    expect(res.statusCode).toBe(200);
    const d = res.json<Record<string, unknown> & { explain: { purpose: string; actions: { operationId: string }[] } }>();
    expect(d).toMatchObject({ element: 'halvard.hosts', decision: 'allow', export: { allowed: true }, copy: { allowed: true } });
    expect(d.fields).toMatchObject({ owner: 'clear', ip: 'clear' });
    expect(d.explain.purpose).toMatch(/device/i);
    expect(d.explain.actions.map((a) => a.operationId)).toEqual(expect.arrayContaining(['isolateHost', 'releaseHost']));
    expect(JSON.stringify(d.explain)).not.toMatch(/partners-no-pii|requesters/); // policies are not part of Explain
    expect(await last(TEST_IDS.acme, 'render')).toMatchObject({ decision: 'allow', target: { element: 'halvard.hosts' }, actor: { id: 'sam' } });
  });

  it('includes the element\'s resource (schema only), limited to the fields this viewer may see', async () => {
    const d = (await app.inject({ method: 'GET', url: '/v1/elements/halvard.hosts', headers: auth(await lead()) })).json<{ upstream: string; fields: Record<string, string>; resource: { id: string; list: { itemsPath: string[] }; fields: { path: string }[]; listFields: { path: string }[]; actions: { operationId: string; label: string }[] } }>();
    expect(d.upstream).toBe('halvard');
    expect(d.resource.id).toBe('hosts');
    expect(d.resource.list.itemsPath).toEqual(['data']);
    for (const f of [...d.resource.fields, ...d.resource.listFields]) expect(Object.keys(d.fields)).toContain(f.path);
    expect(d.resource.actions.map((a) => a.label)).toEqual(expect.arrayContaining(['Isolate host']));
  });

  it('masks PII for MSSP partners and says which rule did it', async () => {
    const d = (await app.inject({ method: 'GET', url: '/v1/elements/halvard.hosts', headers: auth(await partner()) })).json<Record<string, unknown>>();
    expect(d).toMatchObject({ decision: 'mask', rule: ref('halvard.hosts', 'partners-no-pii'), fields: { owner: 'masked', ip: 'clear' }, export: { allowed: false }, copy: { allowed: false } });
    expect(await last(TEST_IDS.acme, 'render')).toMatchObject({
      decision: 'mask', rule: ref('halvard.hosts', 'partners-no-pii'),
      details: { masked: ['owner'], rules: [ref('halvard.hosts', 'partners-no-pii'), ref('halvard.hosts', 'partners-no-tier-0'), ref('halvard.hosts', 'partner-read-rate')] },
    });
  });

  it('refuses to render a people element inside an AI assistant', async () => {
    const mcp = await gw.mint('acme', 'sam', 'soc-lead', ['halvard.users'], 'mcp');
    const d = (await app.inject({ method: 'GET', url: '/v1/elements/halvard.users', headers: auth(mcp) })).json<Record<string, unknown>>();
    expect(d).toEqual({ element: 'halvard.users', decision: 'deny', rule: ref('halvard.users', 'no-ai-assistants'), reason: 'Personal data about employees is not shown inside AI assistants.' });
    const read = await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/users', headers: auth(mcp) });
    expect(read.statusCode).toBe(403);
    expect(read.json()).toMatchObject({ error: 'not_available', rule: ref('halvard.users', 'no-ai-assistants') });
    expect(read.body).not.toContain('admin@acme.example');
    expect(gw.upstream.calls.filter((c) => c.path.startsWith('/users'))).toHaveLength(0);
    const audit = (await auditOf(TEST_IDS.acme)).filter((e) => e.rule === ref('halvard.users', 'no-ai-assistants'));
    expect(audit.map((e) => [e.action, e.decision])).toEqual([['render', 'deny'], ['read', 'deny']]);
    expect(audit[0]?.details).toMatchObject({ surface: 'mcp' });
  });

  it('keeps people data from roles outside the audience, and the same element works on the web', async () => {
    const d = (await app.inject({ method: 'GET', url: '/v1/elements/halvard.users', headers: auth(await partner()) })).json<Record<string, unknown>>();
    expect(d).toMatchObject({ decision: 'deny', rule: ref('halvard.users', 'customer-staff-only') });
    const web = (await app.inject({ method: 'GET', url: '/v1/elements/halvard.users', headers: auth(await lead()) })).json<Record<string, unknown>>();
    expect(web).toMatchObject({ decision: 'allow' });
  });

  it('denies by residency when the tenant’s region is not one the vendor serves', async () => {
    await gw.store.putTenant({ id: TEST_IDS.acme, vendorId: TEST_IDS.vendor, name: 'Acme Bank', dataResidency: 'ap-south', tier: 'enterprise' });
    const d = (await app.inject({ method: 'GET', url: '/v1/elements/halvard.hosts', headers: auth(await lead()) })).json<Record<string, unknown>>();
    expect(d).toMatchObject({ decision: 'deny', rule: ref('halvard.hosts', 'residency') });
  });

  it('reads plan and residency from the tenant record, cached briefly', async () => {
    const token = await lead();
    expect((await app.inject({ method: 'GET', url: '/v1/elements/halvard.hosts', headers: auth(token) })).json()).toMatchObject({ export: { allowed: true } });
    await gw.store.putTenant({ id: TEST_IDS.acme, vendorId: TEST_IDS.vendor, name: 'Acme Bank', dataResidency: 'eu-west', tier: 'standard' });
    clock += 31_000;
    const d = (await app.inject({ method: 'GET', url: '/v1/elements/halvard.hosts', headers: auth(token) })).json<Record<string, unknown>>();
    expect(d).toMatchObject({ export: { allowed: false }, maxRows: 25 });
  });

  it('answers only for elements in the session', async () => {
    const token = await gw.mint('acme', 'sam', 'soc-lead', ['halvard.alerts']);
    const res = await app.inject({ method: 'GET', url: '/v1/elements/halvard.hosts', headers: auth(token) });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ rule: 'session:element-not-granted' });
  });
});

describe('reads are shaped by the render decision', () => {
  it('never returns a field the manifest does not classify', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(await lead()) });
    expect(res.statusCode).toBe(200);
    const hosts = hostsOf(res.json());
    expect(hosts.map((h) => h.hostname)).toEqual(['acme-ws-0142', 'acme-dc-01']);
    expect(hosts[0]).toMatchObject({ owner: 'dana.levi@acme.example', tags: ['finance'] });
    expect(res.body).not.toContain('vendor_debug');
    expect(res.body).not.toContain('shard-7');
  });

  it('masks PII server-side for partners and removes tier-0 hosts, and logs both', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(await partner()) });
    const hosts = hostsOf(res.json());
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatchObject({ hostname: 'acme-ws-0142', owner: MASK });
    expect(res.body).not.toContain('dana.levi');
    expect(res.body).not.toContain('acme-dc-01');
    expect(await last(TEST_IDS.acme, 'read')).toMatchObject({
      decision: 'mask', rule: ref('halvard.hosts', 'partners-no-pii'),
      details: { masked: ['owner'], rowsRemoved: 1, rowsCapped: 0, rules: [ref('halvard.hosts', 'partners-no-pii'), ref('halvard.hosts', 'partners-no-tier-0'), ref('halvard.hosts', 'partner-read-rate')] },
    });
  });

  it('answers 404 for a record outside the viewer’s row scope', async () => {
    const token = await partner();
    expect((await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts/hst_a1', headers: auth(token) })).json()).toMatchObject({ id: 'hst_a1', owner: MASK });
    const res = await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts/hst_a2', headers: auth(token) });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('acme-dc-01');
    expect(await last(TEST_IDS.acme, 'read')).toMatchObject({ decision: 'deny', rule: ref('halvard.hosts', 'partners-no-tier-0') });
  });

  it('caps rows for the Standard plan through the spec’s own limit parameter', async () => {
    await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts?limit=500&cursor=page2', headers: auth(await standardLead()) });
    // The cap is one page: paging past it is not possible.
    expect(gw.upstream.calls.at(-1)?.path).toBe('/hosts?limit=25');
    expect(await last(TEST_IDS.orion, 'read')).toMatchObject({ rule: ref('halvard.hosts', 'standard-plan-rows'), details: { maxRows: 25 } });
  });

  it('limits partner read volume per element', async () => {
    const token = await partner();
    let status = 200;
    for (let i = 0; i < 121 && status === 200; i++) status = (await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: auth(token) })).statusCode;
    expect(status).toBe(429);
  });

  it('turns upstream error bodies into a plain status, never upstream text', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts/hst_zz', headers: auth(await lead()) });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found', status: 404 });
  });

  it('binds ETags to the decision, so a cached body is never reused under another policy', async () => {
    const etag = 'W/"abc"';
    const wrapped = `"${'x'.repeat(16)}.${Buffer.from(etag).toString('base64url')}"`;
    await app.inject({ method: 'GET', url: '/v1/upstreams/halvard/hosts', headers: { ...auth(await lead()), 'if-none-match': wrapped } });
    // A tag from another decision is dropped, not forwarded.
    expect(gw.upstream.calls.at(-1)?.path).toBe('/hosts');
  });
});

describe('export (deny by default)', () => {
  it('exports CSV for Enterprise SOC leads, with masked and unclassified data left out', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/export/halvard/hosts', headers: auth(await lead()) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="halvard\.hosts-2026-12-17\.csv"$/);
    const [header, ...rows] = res.body.trim().split('\r\n');
    expect(header).toContain('Hostname');
    expect(header).not.toContain('vendor_debug');
    expect(rows).toHaveLength(2);
    // One page at the spec's own maximum page size, never more.
    expect(gw.upstream.calls.at(-1)?.path).toBe('/hosts?limit=200');
    expect(await last(TEST_IDS.acme, 'export')).toMatchObject({ decision: 'allow', rule: ref('halvard.hosts', 'enterprise-leads-export'), details: { rows: 2 } });
  });

  it('follows the upstream’s cursor server-side, so an export is the whole list', async () => {
    for (let i = 0; i < 450; i++) gw.upstream.hosts.acme!.push({ id: `hst_x${String(i)}`, hostname: `acme-ws-${String(i)}`, status: 'online', owner: 'x@acme.example', tags: [] });
    const res = await app.inject({ method: 'GET', url: '/v1/export/halvard/hosts', headers: auth(await lead()) });
    expect(res.body.trim().split('\r\n')).toHaveLength(1 + 452);
    expect(gw.upstream.calls.filter((c) => c.path.startsWith('/hosts')).map((c) => c.path)).toEqual(['/hosts?limit=200', '/hosts?limit=200&cursor=200', '/hosts?limit=200&cursor=400']);
    expect(res.headers['x-facet-truncated']).toBeUndefined();
  });

  it('refuses everyone no rule allows, and logs the default rule', async () => {
    for (const token of [await partner(), await standardLead()]) {
      const res = await app.inject({ method: 'GET', url: '/v1/export/halvard/hosts', headers: auth(token) });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: 'not_available', rule: 'default:export-denied' });
    }
    expect(await last(TEST_IDS.acme, 'export')).toMatchObject({ decision: 'deny', rule: 'default:export-denied' });
    expect(await last(TEST_IDS.orion, 'export')).toMatchObject({ decision: 'deny', rule: 'default:export-denied' });
  });
});

describe('actions under render policy', () => {
  const isolate = (token: string, id: string) =>
    app.inject({ method: 'POST', url: '/v1/actions', headers: auth(token), payload: { upstream: 'halvard', operationId: 'isolateHost', params: { id }, body: { reason: 'beaconing' } } });

  it('packages containment by plan: Standard customers see it blocked with the plan as the reason', async () => {
    const token = await standardLead();
    const states = (await app.inject({ method: 'GET', url: '/v1/actions', headers: auth(token) })).json<{ actions: { operationId: string; decision: string; reason: string }[] }>();
    expect(states.actions.find((a) => a.operationId === 'isolateHost')).toMatchObject({ decision: 'block', reason: 'Containing hosts from your own tools is part of the Enterprise plan.' });
    const res = await isolate(token, 'hst_o1');
    expect(res.statusCode).toBe(403);
    expect(await last(TEST_IDS.orion, 'action.blocked')).toMatchObject({ rule: ref('halvard.hosts', 'action:isolateHost:audience') });
  });

  it('a partner cannot act on a host outside their row scope, and learns nothing about it', async () => {
    const token = await partner();
    const res = await isolate(token, 'hst_a2');
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('acme-dc-01');
    expect(gw.upstream.calls.some((c) => c.method === 'POST')).toBe(false);
    expect(await last(TEST_IDS.acme, 'action.blocked')).toMatchObject({ rule: ref('halvard.hosts', 'partners-no-tier-0') });
    expect((await isolate(token, 'hst_a1')).statusCode).toBe(202);
  });

  it('denies an action outside its time window, and re-checks the window when it is approved', async () => {
    const revoke = async () => app.inject({ method: 'POST', url: '/v1/actions', headers: auth(await lead()), payload: { upstream: 'halvard', operationId: 'revokeUserSessions', params: { id: 'usr_acme' } } });
    const requested = await revoke();
    expect(requested.statusCode).toBe(202);
    const id = requested.json<{ approval: { id: string } }>().approval.id;

    clock = Date.parse('2026-12-17T22:30:00Z'); // Thursday 22:30 in London: after hours, approval still valid
    const late = await revoke();
    expect(late.statusCode).toBe(403);
    expect(late.json()).toMatchObject({ rule: ref('halvard.users', 'action:revokeUserSessions:time-window') });
    expect(late.json<{ message: string }>().message).toMatch(/06:00 to 22:00/);

    const other = await gw.mint('acme', 'lee', 'soc-lead', ALL_TEST_ELEMENTS);
    const approve = await app.inject({ method: 'POST', url: `/v1/approvals/${id}/approve`, headers: auth(other), payload: {} });
    expect(approve.statusCode).toBe(403);
    expect((await gw.store.getApproval(TEST_IDS.acme, id))?.status).toBe('pending');
    expect(gw.upstream.calls.some((c) => c.method === 'POST')).toBe(false);

    const audit = (await auditOf(TEST_IDS.acme)).filter((e) => e.rule === ref('halvard.users', 'action:revokeUserSessions:time-window'));
    expect(audit.map((e) => e.action)).toEqual(['action.blocked', 'approval.approve.refused']);
  });
});
