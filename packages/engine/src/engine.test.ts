// The engine's seam: render() and act() (+ approvals and audit) against the mocked company stack.
// Each test is one moment of the demo script.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MASK, modelView } from '@facet/contract';
import { createMockAuth, createMockBilling, createMockFlags, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_USERS } from '@facet/adapters';
import { loadManifest } from '@facet/manifest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createEngine, createMemoryStore, generatePem, loadSigningKeys, type Engine, type MemoryStore } from './index';

const manifest = loadManifest(readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8'));

let clock = Date.parse('2026-12-21T09:00:00Z');
let engine: Engine;
let store: MemoryStore;
let auth: Awaited<ReturnType<typeof createMockAuth>>;
let flags: ReturnType<typeof createMockFlags>;

beforeEach(async () => {
  clock = Date.parse('2026-12-21T09:00:00Z');
  const now = () => clock;
  auth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS, clock: now });
  flags = createMockFlags(DEMO_FLAGS);
  store = createMemoryStore(now);
  const { privatePem, publicPem } = generatePem();
  engine = createEngine({ manifest, auth, flags, backend: createMockBilling({ clock: now }), keys: await loadSigningKeys(privatePem, publicPem), store, clock: now });
});

const as = (user: string) => auth.tokenFor(user);
const invoices = async (user: string) => {
  const r = await engine.render({ token: await as(user), widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
  if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a rendered view');
  return r.payload;
};
const refundOf = (p: Awaited<ReturnType<typeof invoices>>, number: string) => {
  const row = p.rows.find((r) => r.values.number === number);
  const a = row?.actions.find((x) => x.id === 'refund');
  if (a === undefined) throw new Error(`no refund action on ${number}`);
  return a;
};

describe('Render Gate', () => {
  it('Viewer: contact masked, card and internal note never sent, no Refund action', async () => {
    const p = await invoices('vera@northwind');
    expect(p.rows.map((r) => r.values.number)).toEqual(['NW-1001', 'NW-1002']);
    expect(p.rows[0]!.values.contact_email).toBe(MASK);
    expect(JSON.stringify(p)).not.toContain('4242');
    expect(JSON.stringify(p)).not.toContain('renegotiated');
    expect(p.rows.every((r) => r.actions.length === 0)).toBe(true);
    expect(p.notices.join(' ')).toMatch(/Refund is not available/);
  });

  it('Support in Northwind: contact clear, Refund offered with the approval note and the refundable max', async () => {
    const p = await invoices('sam@northwind');
    expect(p.rows[0]!.values.contact_email).toBe('dana@lumen.example');
    expect(p.fields.map((f) => f.key)).not.toContain('card_last4');
    const refund = refundOf(p, 'NW-1001');
    expect(refund.notes).toEqual(["Refunds over $500 need a finance manager's approval."]);
    expect(refund.inputs.find((i) => i.name === 'amount')?.max).toBe(1240);
  });

  it('Support in Globex: refunds flag off, so no Refund action', async () => {
    const p = await invoices('kai@globex');
    expect(p.rows.every((r) => r.actions.length === 0)).toBe(true);
  });

  it('Finance Manager: everything visible, no approval note', async () => {
    const p = await invoices('fiona@northwind');
    expect(p.rows[0]!.values.card_last4).toBe('4242');
    expect(refundOf(p, 'NW-1001').notes).toEqual([]);
  });

  it('a widget behind a flag is unavailable where the flag is off', async () => {
    const r = await engine.render({ token: await as('kate@globex'), widget: 'credits', params: { customer: 'LUMEN-114' }, surface: 'test' });
    expect(r.ok && r.payload.kind).toBe('unavailable');
  });

  it('the model view carries only toModel fields and no capabilities', async () => {
    const view = JSON.stringify(modelView(await invoices('sam@northwind')));
    expect(view).not.toContain('dana@');
    expect(view).not.toContain('eyJ');
    expect(view).toContain('NW-1001');
  });
});

describe('Action Gate', () => {
  it('Support refunds $120 directly', async () => {
    const r = await engine.act({ token: await as('sam@northwind'), capability: refundOf(await invoices('sam@northwind'), 'NW-1002').capability, input: { amount: 120 }, surface: 'test' });
    expect(r).toMatchObject({ outcome: 'executed', status: 200 });
  });

  it('Support refunding $740 goes to approval; the Finance Manager approves and it executes', async () => {
    const r = await engine.act({ token: await as('sam@northwind'), capability: refundOf(await invoices('sam@northwind'), 'NW-1001').capability, input: { amount: 740, reason: 'downgrade' }, surface: 'test' });
    expect(r).toMatchObject({ outcome: 'pending_approval', rule: 'manifest:invoices.refund#big-refund' });
    expect(await engine.decide(await as('sam@northwind'), r.approvalId!, 'approve', 'test')).toMatchObject({ outcome: 'blocked', rule: 'approval:no-self-approval' });
    expect(await engine.decide(await as('fiona@northwind'), r.approvalId!, 'approve', 'test')).toMatchObject({ outcome: 'executed' });
    const p = await invoices('fiona@northwind');
    expect(p.rows.find((x) => x.values.number === 'NW-1001')!.values.refundable).toBe(500);
  });

  it('names the record people know on an approval, and tells open screens when one is made and decided', async () => {
    const seen: string[] = [];
    engine.onChange((e) => seen.push(`${e.reason}:${e.tenantId ?? '*'}`));
    const r = await engine.act({ token: await as('sam@northwind'), capability: refundOf(await invoices('sam@northwind'), 'NW-1001').capability, input: { amount: 740 }, surface: 'test' });
    const listed = await engine.listApprovals(await as('fiona@northwind'));
    expect(listed.ok && listed.approvals.find((a) => a.id === r.approvalId)).toMatchObject({ recordName: 'NW-1001', canDecide: true });
    await engine.decide(await as('fiona@northwind'), r.approvalId!, 'approve', 'test');
    expect(seen.filter((x) => x === 'approval:northwind')).toHaveLength(2);
  });

  it('blocks a replayed capability', async () => {
    const cap = refundOf(await invoices('sam@northwind'), 'NW-1002').capability;
    await engine.act({ token: await as('sam@northwind'), capability: cap, input: { amount: 10 }, surface: 'test' });
    expect(await engine.act({ token: await as('sam@northwind'), capability: cap, input: { amount: 10 }, surface: 'test' })).toMatchObject({ outcome: 'blocked', rule: 'capability:replayed' });
  });

  it('blocks a capability used by another user or another tenant', async () => {
    const cap = refundOf(await invoices('sam@northwind'), 'NW-1002').capability;
    expect(await engine.act({ token: await as('kai@globex'), capability: cap, input: { amount: 10 }, surface: 'test' })).toMatchObject({ rule: 'capability:other-tenant' });
    expect(await engine.act({ token: await as('vera@northwind'), capability: cap, input: { amount: 10 }, surface: 'test' })).toMatchObject({ rule: 'capability:other-user' });
  });

  it('blocks a forged or expired capability', async () => {
    expect(await engine.act({ token: await as('vera@northwind'), capability: 'refund NW-1001', input: { amount: 10 }, surface: 'test' })).toMatchObject({ rule: 'capability:invalid' });
    const cap = refundOf(await invoices('sam@northwind'), 'NW-1002').capability;
    clock += 120_000;
    expect(await engine.act({ token: await as('sam@northwind'), capability: cap, input: { amount: 10 }, surface: 'test' })).toMatchObject({ rule: 'capability:expired' });
  });

  it('blocks a swapped record id and a raised amount', async () => {
    const p = await invoices('sam@northwind');
    expect(await engine.act({ token: await as('sam@northwind'), capability: refundOf(p, 'NW-1002').capability, input: { amount: 10, id: 'inv_o_1003' }, surface: 'test' })).toMatchObject({ rule: 'input:unknown-field' });
    expect(await engine.act({ token: await as('sam@northwind'), capability: refundOf(p, 'NW-1001').capability, input: { amount: 5000 }, surface: 'test' })).toMatchObject({ rule: 'manifest:invoices.refund#over-refundable' });
  });

  it('blocks a still-rendered button after the flag is turned off or the role is downgraded', async () => {
    const p = await invoices('sam@northwind');
    flags.set('northwind', 'refunds_v2', false);
    expect(await engine.act({ token: await as('sam@northwind'), capability: refundOf(p, 'NW-1002').capability, input: { amount: 10 }, surface: 'test' })).toMatchObject({ rule: 'flag:refunds_v2' });
    flags.set('northwind', 'refunds_v2', true);
    const p2 = await invoices('sam@northwind');
    auth.setRoles('sam@northwind', ['viewer']);
    expect(await engine.act({ token: await as('sam@northwind'), capability: refundOf(p2, 'NW-1002').capability, input: { amount: 10 }, surface: 'test' })).toMatchObject({ rule: 'permission:refunds:create' });
  });

  it('delegates velocity to the backend: the third refund for a customer in 24 h needs approval', async () => {
    for (const amount of [10, 20]) {
      const r = await engine.act({ token: await as('fiona@northwind'), capability: refundOf(await invoices('fiona@northwind'), 'NW-1002').capability, input: { amount }, surface: 'test' });
      expect(r.outcome).toBe('executed');
    }
    const third = await engine.act({ token: await as('fiona@northwind'), capability: refundOf(await invoices('fiona@northwind'), 'NW-1002').capability, input: { amount: 5 }, surface: 'test' });
    expect(third).toMatchObject({ outcome: 'pending_approval', rule: 'manifest:invoices.refund#refund-velocity' });
    expect(third.reason).toMatch(/LUMEN-114 already had 2 refunds/);
  });
});

describe('A second widget with its own action: account credits', () => {
  const credits = async (user: string) => {
    const r = await engine.render({ token: await as(user), widget: 'credits', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok) throw new Error('expected a render');
    return r.payload;
  };
  const issueOf = async (user: string) => {
    const p = await credits(user);
    if (p.kind === 'unavailable') throw new Error('expected a view');
    const a = p.rows[0]!.actions.find((x) => x.id === 'issue_credit');
    if (a === undefined) throw new Error('no Issue credit action');
    return a;
  };

  it('Support issues a small credit directly; the balance moves', async () => {
    const a = await issueOf('sam@northwind');
    expect(a.notes).toEqual(["Goodwill credits over $50 need a finance manager's approval.", "Credits over $100 need a finance manager's approval."]);
    expect(await engine.act({ token: await as('sam@northwind'), capability: a.capability, input: { amount: 40, reason: 'Downtime on Dec 19', kind: 'outage', notify_customer: true }, surface: 'test' }))
      .toMatchObject({ outcome: 'executed', result: { customer: 'LUMEN-114', amount: 40, balance: 340 } });
    const after = await credits('sam@northwind');
    expect(after.kind !== 'unavailable' && after.rows[0]!.values.balance).toBe(340);
  });

  it('Support asking for $250 waits for the Finance Manager, who approves; Support cannot approve it', async () => {
    const a = await issueOf('sam@northwind');
    const r = await engine.act({ token: await as('sam@northwind'), capability: a.capability, input: { amount: 250, reason: 'Double charge in November', kind: 'billing_error' }, surface: 'test' });
    expect(r).toMatchObject({ outcome: 'pending_approval', rule: 'manifest:credits.issue_credit#big-credit' });
    expect(await engine.decide(await as('sam@northwind'), r.approvalId!, 'approve', 'test')).toMatchObject({ outcome: 'blocked' });
    expect(await engine.decide(await as('fiona@northwind'), r.approvalId!, 'approve', 'test')).toMatchObject({ outcome: 'executed', result: { balance: 550 } });
  });

  it('the Finance Manager issues $250 directly; nobody can go past the input limits, and the Viewer gets no widget', async () => {
    const fiona = await issueOf('fiona@northwind');
    expect(await engine.act({ token: await as('fiona@northwind'), capability: fiona.capability, input: { amount: 250, reason: 'Goodwill', kind: 'goodwill' }, surface: 'test' })).toMatchObject({ outcome: 'executed' });
    const sam = await issueOf('sam@northwind');
    expect(await engine.act({ token: await as('sam@northwind'), capability: sam.capability, input: { amount: 5000, reason: 'x', kind: 'outage' }, surface: 'test' })).toMatchObject({ outcome: 'blocked' });
    const sam2 = await issueOf('sam@northwind');
    expect(await engine.act({ token: await as('sam@northwind'), capability: sam2.capability, input: { amount: 20 }, surface: 'test' })).toMatchObject({ outcome: 'blocked' });
    expect(await credits('vera@northwind')).toMatchObject({ kind: 'unavailable' });
  });

  it('offers Kind as a picker and Email the customer as a switch; the Action Gate takes only the listed kinds', async () => {
    const a = await issueOf('sam@northwind');
    expect(a.inputs.find((i) => i.name === 'kind')).toEqual({ name: 'kind', label: 'Kind', type: 'choice', required: true, options: ['goodwill', 'outage', 'billing_error'] });
    expect(a.inputs.find((i) => i.name === 'notify_customer')).toEqual({ name: 'notify_customer', label: 'Email the customer', type: 'boolean', required: false });
    const act = async (input: Record<string, unknown>) => engine.act({ token: await as('sam@northwind'), capability: (await issueOf('sam@northwind')).capability, input, surface: 'test' });
    expect(await act({ amount: 20, reason: 'x', kind: 'promo' })).toMatchObject({ outcome: 'blocked', rule: 'input:not-an-option' });
    expect(await act({ amount: 20, reason: 'x', kind: ['outage'] })).toMatchObject({ outcome: 'blocked', rule: 'input:not-an-option' });
    expect(await act({ amount: 20, reason: 'x', kind: 'outage', notify_customer: 'yes' })).toMatchObject({ outcome: 'blocked', rule: 'input:invalid' });
    expect(await act({ amount: 20, reason: 'x' })).toMatchObject({ outcome: 'blocked', rule: 'input:missing' });
  });

  it('a rule can read the choice: a $60 goodwill credit waits for approval, a $60 outage credit goes through', async () => {
    const a = await issueOf('sam@northwind');
    expect(await engine.act({ token: await as('sam@northwind'), capability: a.capability, input: { amount: 60, reason: 'Sorry', kind: 'goodwill' }, surface: 'test' }))
      .toMatchObject({ outcome: 'pending_approval', rule: 'manifest:credits.issue_credit#goodwill-credit' });
    const b = await issueOf('sam@northwind');
    expect(await engine.act({ token: await as('sam@northwind'), capability: b.capability, input: { amount: 60, reason: 'Downtime', kind: 'outage' }, surface: 'test' }))
      .toMatchObject({ outcome: 'executed', result: { kind: 'outage', notifyCustomer: false } });
  });
});

describe('"What they saw" audit log', () => {
  it('records each render with its exact payload (capabilities by id only), and each decision with its rule', async () => {
    await invoices('vera@northwind');
    await engine.act({ token: await as('vera@northwind'), capability: 'forged', input: {}, surface: 'test' });
    const log = await engine.audit('northwind');
    expect(log.map((e) => [e.kind, e.outcome, e.rule])).toEqual([
      ['render', 'rendered', 'manifest:invoices#render'],
      ['action', 'blocked', 'capability:invalid'],
    ]);
    const snap = (await engine.snapshot(log[0]!.snapshot!)) as Awaited<ReturnType<typeof invoices>>;
    expect(snap.rows[0]!.values.contact_email).toBe(MASK);
    expect(log[0]!.context).toMatchObject({ roles: ['viewer'], flags: { refunds_v2: true } });
  });

  it('verifies, and shows where the chain breaks after tampering', async () => {
    await invoices('sam@northwind');
    await invoices('sam@northwind');
    expect(await engine.verify('northwind')).toMatchObject({ ok: true, count: 2 });
    store.tamper('northwind', 1);
    expect(await engine.verify('northwind')).toMatchObject({ ok: false, brokenAt: 1 });
  });
});

describe('Manifest updates', () => {
  const text = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
  const admin = { userId: 'admin@console', roles: ['manifest_admin'] };

  it('applies to the next render: Support now sees the card', async () => {
    const next = text.replace('card_last4:    { label: Card, show: { roles: [finance_manager] }', 'card_last4:    { label: Card, show: { roles: [support, finance_manager] }');
    await engine.updateManifest(loadManifest(next), { text: next, actor: admin, surface: 'test', tenants: ['northwind'] });
    expect((await invoices('sam@northwind')).rows[0]!.values.card_last4).toBe('4242');
  });

  it('applies to a capability issued before the change, and is written to the audit chain', async () => {
    const cap = refundOf(await invoices('sam@northwind'), 'NW-1002').capability;
    const next = text.replace('value: 500 }', 'value: 100 }');
    const { hash, changes } = await engine.updateManifest(loadManifest(next), { text: next, actor: admin, surface: 'test', tenants: ['northwind', 'globex'] });
    expect(changes).toEqual([{ path: 'widgets.invoices.actions.refund.rules.big-refund.when.0.value', change: 'changed', from: 500, to: 100 }]);
    expect(await engine.act({ token: await as('sam@northwind'), capability: cap, input: { amount: 120 }, surface: 'test' })).toMatchObject({ outcome: 'pending_approval', rule: 'manifest:invoices.refund#big-refund' });

    const entry = (await engine.audit('northwind')).find((e) => e.kind === 'manifest.update');
    expect(entry).toMatchObject({ outcome: 'updated', actor: admin, snapshot: hash, rule: `manifest:version#${hash.slice(0, 12)}` });
    expect(await engine.snapshot(hash)).toEqual({ manifest: next });
    expect(await engine.verify('northwind')).toMatchObject({ ok: true });
    expect((await engine.audit('globex')).some((e) => e.kind === 'manifest.update')).toBe(true);
  });
});

describe('An AI agent gets less than its person', () => {
  // The same people, but each token marked as delegated to an MCP client (what the OAuth broker issues).
  let agentEngine: Engine;
  const AGENT = 'mcp-client-claude';
  beforeEach(async () => {
    const now = () => clock;
    const viaAgent = {
      verify: async (t: string) => (t.startsWith('agent:') ? { ...(await auth.verify(t.slice(6))), agent: AGENT } : auth.verify(t)),
      check: auth.check.bind(auth),
    };
    const { privatePem, publicPem } = generatePem();
    agentEngine = createEngine({ manifest, auth: viaAgent, flags, backend: createMockBilling({ clock: now }), keys: await loadSigningKeys(privatePem, publicPem), store, clock: now });
  });
  const agentToken = async (user: string) => `agent:${await as(user)}`;
  const renderFor = async (token: string) => {
    const r = await agentEngine.render({ token, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'web' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a rendered view');
    return r.payload;
  };

  it('a refund the person could run directly waits for a finance manager when an agent asks', async () => {
    const tok = await agentToken('sam@northwind');
    const r = await agentEngine.act({ token: tok, capability: refundOf(await renderFor(tok), 'NW-1002').capability, input: { amount: 120 }, surface: 'web' });
    expect(r).toMatchObject({ outcome: 'pending_approval', rule: 'manifest:invoices.refund#agents' });
  });

  it('a capability works only where it was rendered: the agent cannot use the person\'s, nor the person the agent\'s', async () => {
    const personCap = refundOf(await renderFor(await as('sam@northwind')), 'NW-1002').capability;
    expect(await agentEngine.act({ token: await agentToken('sam@northwind'), capability: personCap, input: { amount: 10 }, surface: 'mcp' })).toMatchObject({ outcome: 'blocked', rule: 'capability:other-agent' });
    const agentCap = refundOf(await renderFor(await agentToken('sam@northwind')), 'NW-1002').capability;
    expect(await agentEngine.act({ token: await as('sam@northwind'), capability: agentCap, input: { amount: 10 }, surface: 'web' })).toMatchObject({ outcome: 'blocked', rule: 'capability:other-agent' });
  });

  it('an agent cannot decide an approval, even for a finance manager', async () => {
    const r = await agentEngine.act({ token: await as('sam@northwind'), capability: refundOf(await renderFor(await as('sam@northwind')), 'NW-1001').capability, input: { amount: 740 }, surface: 'web' });
    expect(await agentEngine.decide(await agentToken('fiona@northwind'), r.approvalId!, 'approve', 'web')).toMatchObject({ outcome: 'blocked', rule: 'approval:agent' });
    expect(await agentEngine.decide(await as('fiona@northwind'), r.approvalId!, 'approve', 'web')).toMatchObject({ outcome: 'executed' });
  });

  it('the log names the agent, and a header cannot make it look like the person\'s own app', async () => {
    await renderFor(await agentToken('sam@northwind'));
    const last = (await store.listAudit('northwind')).at(-1)!;
    expect(last.actor).toMatchObject({ userId: 'sam@northwind', agent: AGENT });
    expect(last.surface).toBe('agent');
  });
});

describe('What the backend is told', () => {
  it('each write carries a no-repeat key from its capability, and reads carry the log reference', async () => {
    const seen: { op: string; ctx: Record<string, unknown> }[] = [];
    const real = createMockBilling({ clock: () => clock });
    const spy = {
      read: async (op: string, p: Readonly<Record<string, string>>, ctx: Parameters<typeof real.read>[2]) => { seen.push({ op, ctx: { ...ctx } }); return real.read(op, p, ctx); },
      execute: async (op: string, i: Readonly<Record<string, unknown>>, ctx: Parameters<typeof real.execute>[2]) => { seen.push({ op, ctx: { ...ctx } }); return real.execute(op, i, ctx); },
    };
    const { privatePem, publicPem } = generatePem();
    const e = createEngine({ manifest, auth, flags, backend: spy, keys: await loadSigningKeys(privatePem, publicPem), store, clock: () => clock });
    const r = await e.render({ token: await as('sam@northwind'), widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    expect(seen[0]!.ctx.requestId).toBe(r.payload.renderId);
    const cap = refundOf(r.payload, 'NW-1002').capability;
    await e.act({ token: await as('sam@northwind'), capability: cap, input: { amount: 10 }, surface: 'test' });
    const write = seen.find((s) => s.op === 'createRefund')!;
    expect(write.ctx.idempotencyKey).toMatch(/^cordon-[0-9a-f-]{36}$/);
    expect(write.ctx.idempotencyKey).toBe(`cordon-${String(write.ctx.requestId)}`);
    const last = (await store.listAudit('northwind')).at(-1)!;
    expect(last.context.requestId).toBe(write.ctx.requestId);
  });
});

describe('Budgets in the engine', () => {
  it('a looping caller gets 429 after its budget, and the refusal is in the log', async () => {
    const { privatePem, publicPem } = generatePem();
    const e = createEngine({ manifest, auth, flags, backend: createMockBilling({ clock: () => clock }), keys: await loadSigningKeys(privatePem, publicPem), store, clock: () => clock, limits: { actionsPerPerson: 1, rendersPerTenant: 2 } });
    const tok = await as('sam@northwind');
    const r1 = await e.render({ token: tok, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    await e.render({ token: tok, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    expect(await e.render({ token: tok, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' })).toMatchObject({ ok: false, status: 429 });
    if (!r1.ok || r1.payload.kind === 'unavailable') throw new Error('expected a view');
    expect(await e.act({ token: tok, capability: refundOf(r1.payload, 'NW-1002').capability, input: { amount: 5 }, surface: 'test' })).toMatchObject({ outcome: 'executed' });
    expect(await e.act({ token: tok, capability: refundOf(r1.payload, 'NW-1001').capability, input: { amount: 5 }, surface: 'test' })).toMatchObject({ status: 429, rule: 'limit:person-actions' });
    expect((await store.listAudit('northwind')).at(-1)).toMatchObject({ outcome: 'blocked', rule: 'limit:person-actions' });
  });
});

describe('Rules a customer organisation adds (only stricter)', () => {
  const build = async (rules: string) => {
    const { tenantRulesFromJson } = await import('./index');
    const { privatePem, publicPem } = generatePem();
    const viaAgent = {
      verify: async (t: string) => (t.startsWith('agent:') ? { ...(await auth.verify(t.slice(6))), agent: 'mcp-client' } : auth.verify(t)),
      check: auth.check.bind(auth),
    };
    return createEngine({ manifest, auth: viaAgent, flags, backend: createMockBilling({ clock: () => clock }), keys: await loadSigningKeys(privatePem, publicPem), store, clock: () => clock, tenantRules: tenantRulesFromJson(rules) });
  };
  const view = async (e: Engine, token: string) => {
    const r = await e.render({ token, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    return r.payload;
  };

  it('a lower approval threshold sends a $120 refund for approval, and the screen says so', async () => {
    const e = await build('{"northwind": {"actions": {"invoices.refund": {"approvalAbove": {"input": "amount", "above": 100}}}}}');
    const p = await view(e, await as('sam@northwind'));
    expect(refundOf(p, 'NW-1002').notes.join(' ')).toMatch(/over 100 needs approval/);
    const r = await e.act({ token: await as('sam@northwind'), capability: refundOf(p, 'NW-1002').capability, input: { amount: 120 }, surface: 'test' });
    expect(r).toMatchObject({ outcome: 'pending_approval', rule: 'tenant:northwind#invoices.refund.approval-above' });
    const small = await e.act({ token: await as('sam@northwind'), capability: refundOf(await view(e, await as('sam@northwind')), 'NW-1002').capability, input: { amount: 50 }, surface: 'test' });
    expect(small).toMatchObject({ outcome: 'executed' });
  });

  it('a field hidden and an action turned off for one organisation only', async () => {
    const e = await build('{"northwind": {"hide": ["invoices.contact_email"], "actions": {"invoices.refund": {"off": true}}}}');
    const p = await view(e, await as('sam@northwind'));
    expect(p.fields.map((f) => f.key)).not.toContain('contact_email');
    expect(JSON.stringify(p)).not.toContain('dana@lumen.example');
    expect(p.rows.every((row) => row.actions.length === 0)).toBe(true);
    expect(p.notices.join(' ')).toMatch(/turned off for your organisation/);
  });

  it('an organisation can keep an action from agents, and can never loosen the manifest', async () => {
    const e = await build('{"northwind": {"actions": {"invoices.refund": {"agents": "never"}}}}');
    const p = await view(e, `agent:${await as('sam@northwind')}`);
    expect(p.rows.every((row) => row.actions.every((x) => x.id !== 'refund'))).toBe(true);
    // A rule that tries to loosen ("agents" may only be approval or never) is refused when loaded.
    const { tenantRulesFromJson } = await import('./index');
    expect(() => tenantRulesFromJson('{"northwind": {"actions": {"invoices.refund": {"agents": "allow"}}}}')).toThrow();
    // The manifest's agents: approval still holds for an organisation that set nothing.
    const plain = await build('{}');
    const q = await view(plain, `agent:${await as('sam@northwind')}`);
    expect(await plain.act({ token: `agent:${await as('sam@northwind')}`, capability: refundOf(q, 'NW-1002').capability, input: { amount: 10 }, surface: 'mcp' })).toMatchObject({ outcome: 'pending_approval' });
  });
});

describe('A record is re-read and changed where it was listed', () => {
  // The refund form here also asks for an `id`, as a generated draft can: the record's id must still win.
  const text = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8')
    .replace("          reason: { type: string, label: Reason, maxLength: 200, required: false }\n", "          reason: { type: string, label: Reason, maxLength: 200, required: false }\n          id: { type: string, label: Invoice, required: false }\n");
  const withId = loadManifest(text);

  it('lookups and writes get the widget parameters, and an input named id cannot redirect the action', async () => {
    const seen: { op: string; args: Record<string, unknown> }[] = [];
    const real = createMockBilling({ clock: () => clock });
    const spy = {
      read: async (op: string, p: Readonly<Record<string, string>>, ctx: Parameters<typeof real.read>[2]) => { seen.push({ op, args: { ...p } }); return real.read(op, p, ctx); },
      execute: async (op: string, i: Readonly<Record<string, unknown>>, ctx: Parameters<typeof real.execute>[2]) => { seen.push({ op, args: { ...i } }); return real.execute(op, i, ctx); },
    };
    const { privatePem, publicPem } = generatePem();
    const e = createEngine({ manifest: withId, auth, flags, backend: spy, keys: await loadSigningKeys(privatePem, publicPem), store, clock: () => clock });
    const r = await e.render({ token: await as('sam@northwind'), widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    const cap = refundOf(r.payload, 'NW-1002').capability;
    const out = await e.act({ token: await as('sam@northwind'), capability: cap, input: { amount: 10, id: 'NW-1001' }, surface: 'test' });
    expect(out, JSON.stringify(out)).toMatchObject({ outcome: 'executed' });
    const lookup = seen.find((s) => s.op === 'getInvoice')!;
    expect(lookup.args).toEqual({ customer: 'LUMEN-114', id: 'inv_o_1002' });
    const write = seen.find((s) => s.op === 'createRefund')!;
    expect(write.args).toMatchObject({ customer: 'LUMEN-114', id: 'inv_o_1002', amount: 10 });
  });

  it('an approved request is carried out where the record was listed', async () => {
    const seen: { op: string; args: Record<string, unknown> }[] = [];
    const real = createMockBilling({ clock: () => clock });
    const spy = {
      read: async (op: string, p: Readonly<Record<string, string>>, ctx: Parameters<typeof real.read>[2]) => { seen.push({ op, args: { ...p } }); return real.read(op, p, ctx); },
      execute: async (op: string, i: Readonly<Record<string, unknown>>, ctx: Parameters<typeof real.execute>[2]) => { seen.push({ op, args: { ...i } }); return real.execute(op, i, ctx); },
    };
    const { privatePem, publicPem } = generatePem();
    const e = createEngine({ manifest, auth, flags, backend: spy, keys: await loadSigningKeys(privatePem, publicPem), store, clock: () => clock });
    const r = await e.render({ token: await as('sam@northwind'), widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    const asked = await e.act({ token: await as('sam@northwind'), capability: refundOf(r.payload, 'NW-1001').capability, input: { amount: 740 }, surface: 'test' });
    expect(asked).toMatchObject({ outcome: 'pending_approval' });
    const listed = await e.listApprovals(await as('fiona@northwind'));
    expect(listed.ok && listed.approvals.find((a) => a.id === asked.approvalId)).toMatchObject({ scope: { customer: 'LUMEN-114' } });
    expect(await e.decide(await as('fiona@northwind'), asked.approvalId!, 'approve', 'test')).toMatchObject({ outcome: 'executed' });
    expect(seen.filter((x) => x.op === 'createRefund').at(-1)!.args).toMatchObject({ customer: 'LUMEN-114', amount: 740 });
  });

  it('a capability whose scope was changed does not verify', async () => {
    const r = await invoices('sam@northwind');
    const cap = refundOf(r, 'NW-1002').capability;
    const [h, p, s] = cap.split('.');
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString()) as Record<string, unknown>;
    const forged = `${h!}.${Buffer.from(JSON.stringify({ ...claims, scp: { customer: 'OTHER-1' } })).toString('base64url')}.${s!}`;
    const out = await engine.act({ token: await as('sam@northwind'), capability: forged, input: { amount: 10 }, surface: 'test' });
    expect(out).toMatchObject({ outcome: 'blocked' });
  });
});
