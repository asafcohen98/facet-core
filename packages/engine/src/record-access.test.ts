// Record access: the backend is called with a credential that reaches every customer's records (a service key,
// client credentials), as a third-party API or a vendor's own admin API is. The widget's `requires` says the
// person may use the widget; `access` says which records are theirs. Each test has the service able to reach a
// record the person may not, and checks that Cordon refuses it, on the read and on the action.
import { createMockAuth, createMockFlags, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_USERS, type AuthAdapter, type BackendAdapter } from '@facet/adapters';
import { loadManifest } from '@facet/manifest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createEngine, createMemoryStore, generatePem, loadSigningKeys, type Engine, type MemoryStore } from './index';

interface Alert { id: string; team: string; owner: string; title: string; status: string }

/** A backend that answers whatever it is asked, for any team: what a service credential reaches. */
function serviceBackend(alerts: Alert[]) {
  const calls: { op: string; params: Readonly<Record<string, unknown>> }[] = [];
  const backend: BackendAdapter = {
    read: async (op, params) => {
      calls.push({ op, params });
      if (op === 'listTeamAlerts') return { data: params.teamId === undefined ? alerts : alerts.filter((a) => a.team === params.teamId) };
      if (op === 'listAllAlerts') return { data: alerts };
      const a = alerts.find((x) => x.id === params.id);
      if (a === undefined) throw Object.assign(new Error('not found'), { code: 'not_found' });
      return a;
    },
    execute: async (op, input) => {
      calls.push({ op, params: input });
      const a = alerts.find((x) => x.id === input.id);
      if (a !== undefined) a.status = 'acknowledged';
      return { ok: true, status: 200, body: {} };
    },
  };
  return { backend, calls };
}

const fields = `
    fields:
      title: { label: Title, toModel: true }
      status: { label: Status }`;
const ack = `
    actions:
      acknowledge:
        label: Acknowledge
        execute: { op: acknowledgeAlert }
        requires: { permission: refunds:create }
        default: allow
        approvers: [finance_manager]`;

const MANIFEST = `
version: 1
widgets:
  team_alerts:
    title: Team alerts
    kind: table
    source: { op: listTeamAlerts, params: [teamId], items: data }
    lookup: { op: getAlert }
    requires: { permission: invoices:read }
    access:
      params: { teamId: tenant }
      match: [{ field: team, is: tenant }]${fields}${ack}
  all_alerts:
    title: Every alert the service can see
    kind: table
    source: { op: listAllAlerts, items: data }
    lookup: { op: getAlert }
    requires: { permission: invoices:read }
    access:
      match: [{ field: team, is: tenant }]${fields}${ack}
  my_alerts:
    title: Alerts I own
    kind: table
    source: { op: listAllAlerts, items: data }
    lookup: { op: getAlert }
    requires: { permission: invoices:read }
    access:
      permission: alerts:open${fields}${ack}
  unscoped:
    title: No access rule (the gap)
    kind: table
    source: { op: listAllAlerts, items: data }
    lookup: { op: getAlert }
    requires: { permission: invoices:read }${fields}
`;

const seed = (): Alert[] => [
  { id: 'n1', team: 'northwind', owner: 'sam@northwind', title: 'Northwind disk', status: 'open' },
  { id: 'n2', team: 'northwind', owner: 'vera@northwind', title: 'Northwind queue', status: 'open' },
  { id: 'g1', team: 'globex', owner: 'kai@globex', title: 'Globex secret outage', status: 'open' },
];

let engine: Engine;
let store: MemoryStore;
let mock: Awaited<ReturnType<typeof createMockAuth>>;
let alerts: Alert[];
let calls: ReturnType<typeof serviceBackend>['calls'];
/** Per-record decisions the policy engine was asked for. */
let asked: { user: string; permission: string; id: string | undefined }[];

beforeEach(async () => {
  alerts = seed();
  asked = [];
  mock = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
  // A policy engine that decides `alerts:open` per record: only the alert's owner may open it.
  const auth: AuthAdapter = {
    verify: (t) => mock.verify(t),
    check: async (p, permission, resource, opts) => {
      if (permission !== 'alerts:open') return mock.check(p, permission, resource, opts);
      asked.push({ user: p.userId, permission, id: resource?.id });
      const a = alerts.find((x) => x.id === resource?.id);
      return a !== undefined && resource?.type === 'my_alerts' && a.owner === p.userId ? { allow: true } : { allow: false, reason: 'Not your alert.', ruleCode: 'alerts.owner' };
    },
  };
  const sb = serviceBackend(alerts);
  calls = sb.calls;
  store = createMemoryStore();
  const { privatePem, publicPem } = generatePem();
  engine = createEngine({ manifest: loadManifest(MANIFEST), auth, flags: createMockFlags(DEMO_FLAGS), backend: sb.backend, keys: await loadSigningKeys(privatePem, publicPem), store });
});

const render = async (user: string, widget: string, params?: Record<string, string>) =>
  engine.render({ token: await mock.tokenFor(user), widget, ...(params === undefined ? {} : { params }), surface: 'test' });
const rows = async (user: string, widget: string, params?: Record<string, string>) => {
  const r = await render(user, widget, params);
  if (!r.ok || r.payload.kind === 'unavailable') throw new Error(`expected rows, got ${JSON.stringify(r)}`);
  return r.payload.rows;
};

describe('the gap this closes', () => {
  it('without access, the widget shows whatever the service credential reaches, another organisation included', async () => {
    // Kept as a reminder of why the proxy refuses to start such a manifest behind a service credential.
    expect((await rows('sam@northwind', 'unscoped')).map((r) => r.id)).toContain('g1');
  });
});

describe('access.params: a list asked for by a parameter', () => {
  it('fills in the person\'s own team when the caller leaves it out', async () => {
    expect((await rows('sam@northwind', 'team_alerts')).map((r) => r.id)).toEqual(['n1', 'n2']);
    expect(calls.at(-1)).toEqual({ op: 'listTeamAlerts', params: { teamId: 'northwind' } });
  });

  it('refuses another team before the backend is called, though the service could read it', async () => {
    const before = calls.length;
    const r = await render('sam@northwind', 'team_alerts', { teamId: 'globex' });
    expect(r.ok && r.payload.kind).toBe('unavailable');
    expect(JSON.stringify(r)).not.toContain('Globex secret outage');
    expect(calls.length).toBe(before);
    const last = (await store.listAudit('northwind')).at(-1);
    expect(last).toMatchObject({ kind: 'render', outcome: 'unavailable', rule: 'manifest:team_alerts#access.params.teamId' });
  });
});

describe('access.match: records carry who they belong to', () => {
  it('drops the records of another organisation that the backend returned, and logs how many', async () => {
    const r = await rows('sam@northwind', 'all_alerts');
    expect(r.map((x) => x.id)).toEqual(['n1', 'n2']);
    expect((await store.listAudit('northwind')).at(-1)?.context).toMatchObject({ recordsOutOfReach: 1 });
    expect((await rows('kai@globex', 'all_alerts')).map((x) => x.id)).toEqual(['g1']);
  });

  it('a record whose owner field is missing never matches', async () => {
    alerts.push({ id: 'x1', title: 'No team', status: 'open', owner: 'sam@northwind' } as unknown as Alert);
    expect((await rows('sam@northwind', 'all_alerts')).map((x) => x.id)).not.toContain('x1');
  });

  it('refuses the action when the record moved to another organisation after the render', async () => {
    const cap = (await rows('sam@northwind', 'all_alerts')).find((x) => x.id === 'n1')?.actions[0]?.capability ?? '';
    alerts[0]!.team = 'globex';
    const res = await engine.act({ token: await mock.tokenFor('sam@northwind'), capability: cap, input: {}, surface: 'test' });
    expect(res).toMatchObject({ outcome: 'blocked', status: 403, rule: 'manifest:all_alerts#access.match.team' });
    expect(calls.some((c) => c.op === 'acknowledgeAlert')).toBe(false);
  });

  it('still runs the action on the person\'s own record', async () => {
    const cap = (await rows('sam@northwind', 'team_alerts')).find((x) => x.id === 'n1')?.actions[0]?.capability ?? '';
    const res = await engine.act({ token: await mock.tokenFor('sam@northwind'), capability: cap, input: {}, surface: 'test' });
    expect(res.outcome).toBe('executed');
    expect(calls.at(-1)).toEqual({ op: 'acknowledgeAlert', params: { teamId: 'northwind', id: 'n1' } });
  });
});

describe('access.permission: the policy engine decides each record', () => {
  it('asks per record, with the record as the resource, and shows only the allowed ones', async () => {
    expect((await rows('sam@northwind', 'my_alerts')).map((x) => x.id)).toEqual(['n1']);
    expect(asked).toEqual(expect.arrayContaining([
      { user: 'sam@northwind', permission: 'alerts:open', id: 'n1' },
      { user: 'sam@northwind', permission: 'alerts:open', id: 'g1' },
    ]));
  });

  it('asks again, live, before the action, and blocks when the answer changed', async () => {
    const cap = (await rows('sam@northwind', 'my_alerts'))[0]?.actions[0]?.capability ?? '';
    alerts[0]!.owner = 'vera@northwind';
    const res = await engine.act({ token: await mock.tokenFor('sam@northwind'), capability: cap, input: {}, surface: 'test' });
    expect(res).toMatchObject({ outcome: 'blocked', rule: 'policy:alerts.owner' });
    expect(calls.some((c) => c.op === 'acknowledgeAlert')).toBe(false);
  });

  it('a policy engine that errors refuses the record', async () => {
    const { privatePem, publicPem } = generatePem();
    const failing: AuthAdapter = { verify: (t) => mock.verify(t), check: async (p, perm, res, o) => (perm === 'alerts:open' ? Promise.reject(new Error('down')) : mock.check(p, perm, res, o)) };
    const e = createEngine({ manifest: loadManifest(MANIFEST), auth: failing, flags: createMockFlags(DEMO_FLAGS), backend: serviceBackend(seed()).backend, keys: await loadSigningKeys(privatePem, publicPem), store: createMemoryStore() });
    const r = await e.render({ token: await mock.tokenFor('sam@northwind'), widget: 'my_alerts', surface: 'test' });
    expect(r.ok && r.payload.kind === 'table' ? r.payload.rows : 'x').toEqual([]);
  });
});

describe('the manifest', () => {
  it('refuses an access param the source does not take, and an empty access block', () => {
    expect(() => loadManifest(MANIFEST.replace('params: { teamId: tenant }', 'params: { orgId: tenant }'))).toThrow(/access\.params\.orgId: not one of the source's params/);
    expect(() => loadManifest(MANIFEST.replace(/access:\n {6}permission: alerts:open/, 'access: {}'))).toThrow(/at least one of params, match, permission or enforcedBy/);
  });
});

describe('approvals', () => {
  const approvalEngine = async () => {
    const { privatePem, publicPem } = generatePem();
    const sb = serviceBackend(alerts);
    const e = createEngine({ manifest: loadManifest(MANIFEST.replaceAll('default: allow', 'default: approval')), auth: mock, flags: createMockFlags(DEMO_FLAGS), backend: sb.backend, keys: await loadSigningKeys(privatePem, publicPem), store: createMemoryStore() });
    const r = await e.render({ token: await mock.tokenFor('sam@northwind'), widget: 'team_alerts', surface: 'test' });
    const cap = r.ok && r.payload.kind === 'table' ? r.payload.rows[0]?.actions[0]?.capability ?? '' : '';
    const pending = await e.act({ token: await mock.tokenFor('sam@northwind'), capability: cap, input: {}, surface: 'test' });
    return { e, sb, approvalId: pending.approvalId ?? '' };
  };

  it('runs an approved request on the requester\'s own record', async () => {
    const { e, sb, approvalId } = await approvalEngine();
    const res = await e.decide(await mock.tokenFor('fiona@northwind'), approvalId, 'approve', 'test');
    expect(res.outcome).toBe('executed');
    expect(sb.calls.at(-1)).toEqual({ op: 'acknowledgeAlert', params: { teamId: 'northwind', id: 'n1' } });
  });

  it('refuses to run it when the record left the requester\'s organisation while it waited', async () => {
    const { e, sb, approvalId } = await approvalEngine();
    alerts[0]!.team = 'globex';
    const res = await e.decide(await mock.tokenFor('fiona@northwind'), approvalId, 'approve', 'test');
    expect(res).toMatchObject({ outcome: 'blocked', rule: 'manifest:team_alerts#access.match.team' });
    expect(sb.calls.some((c) => c.op === 'acknowledgeAlert')).toBe(false);
  });
});
