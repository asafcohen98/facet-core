// Manifest governance: propose, four eyes, stale proposals, rollback, and a restart taking on the
// approved version.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockAuth, createMockBilling, createMockFlags, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_USERS } from '@facet/adapters';
import { loadManifest } from '@facet/manifest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createEngine, createManifestGovernance, createMemoryStore, generatePem, GOVERNANCE_CHAIN, loadSigningKeys, PERMISSION_APPROVE, PERMISSION_PROPOSE,
  verifyChain, type Engine, type ManifestGovernance, type MemoryStore,
} from './index';

const text = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const cardForSupport = text.replace('card_last4:    { label: Card, show: { roles: [finance_manager] }', 'card_last4:    { label: Card, show: { roles: [support, finance_manager] }');
const lowerThreshold = text.replace('value: 500 }', 'value: 100 }');

const OPERATORS = [
  { id: 'ada@ops', name: 'Ada', tenantId: 'ops', roles: ['manifest_editor'] },
  { id: 'lin@ops', name: 'Lin', tenantId: 'ops', roles: ['manifest_approver'] },
  { id: 'max@ops', name: 'Max', tenantId: 'ops', roles: ['manifest_approver'] },
];
const PERMS = { ...DEMO_PERMISSIONS, manifest_editor: [PERMISSION_PROPOSE], manifest_approver: [PERMISSION_PROPOSE, PERMISSION_APPROVE] };

let auth: Awaited<ReturnType<typeof createMockAuth>>;
let store: MemoryStore;
let engine: Engine;
let gov: ManifestGovernance;
let keys: Awaited<ReturnType<typeof loadSigningKeys>>;

const build = async (bootText: string) => {
  engine = createEngine({ manifest: loadManifest(bootText), manifestText: bootText, auth, flags: createMockFlags(DEMO_FLAGS), backend: createMockBilling(), keys, store });
  gov = createManifestGovernance({ engine, auth, store, initialText: bootText, tenants: () => ['northwind', 'globex'] });
  await gov.init();
};

beforeEach(async () => {
  auth = await createMockAuth({ users: [...DEMO_USERS, ...OPERATORS], permissions: PERMS });
  store = createMemoryStore();
  const { privatePem, publicPem } = generatePem();
  keys = await loadSigningKeys(privatePem, publicPem);
  await build(text);
});

const as = (u: string) => auth.tokenFor(u);
const samSeesCard = async () => {
  const r = await engine.render({ token: await as('sam@northwind'), widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
  if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
  return r.payload.rows[0]!.values.card_last4 !== undefined;
};

describe('Manifest governance', () => {
  it('applies a change only when a second admin approves it, and logs every step', async () => {
    const p = await gov.propose(await as('lin@ops'), cardForSupport, 'Support needs the card to match disputes.');
    if (!p.ok) throw new Error(p.reason);
    expect(p.value.changes.map((c) => c.path)).toEqual(['widgets.invoices.fields.card_last4.show.roles']);
    expect(await samSeesCard()).toBe(false);

    expect(await gov.decide(await as('sam@northwind'), p.value.id, 'approve')).toMatchObject({ ok: false, status: 403 });
    expect(await gov.decide(await as('ada@ops'), p.value.id, 'approve')).toMatchObject({ ok: false, status: 403 });
    expect(await gov.decide(await as('lin@ops'), p.value.id, 'approve')).toMatchObject({ ok: false, status: 403, reason: 'Someone else has to approve a change you proposed.' });
    expect(await gov.decide(await as('max@ops'), p.value.id, 'approve')).toMatchObject({ ok: true, value: { status: 'applied', decidedBy: 'max@ops' } });
    expect(await samSeesCard()).toBe(true);
    expect(await gov.decide(await as('lin@ops'), p.value.id, 'reject')).toMatchObject({ ok: false, status: 409 });

    const chain = await store.listAudit(GOVERNANCE_CHAIN);
    expect(chain.map((e) => `${e.kind}:${e.outcome}`)).toEqual(['manifest.proposal:pending_approval', 'manifest.decision:refused', 'manifest.decision:approved']);
    expect(verifyChain(chain, GOVERNANCE_CHAIN)).toMatchObject({ ok: true });
    // Each tenant's own chain records the change too.
    expect((await store.listAudit('northwind')).some((e) => e.kind === 'manifest.update' && e.actor.userId === 'max@ops')).toBe(true);
  });

  it('refuses a proposal made against an older version, a viewer, an invalid manifest and a no-op', async () => {
    const a = await gov.propose(await as('ada@ops'), cardForSupport, '');
    const b = await gov.propose(await as('ada@ops'), lowerThreshold, '');
    if (!a.ok || !b.ok) throw new Error('expected proposals');
    expect((await gov.decide(await as('lin@ops'), a.value.id, 'approve')).ok).toBe(true);
    expect(await gov.decide(await as('lin@ops'), b.value.id, 'approve')).toMatchObject({ ok: false, status: 409, reason: expect.stringContaining('changed since') });
    expect(await gov.decide(await as('lin@ops'), b.value.id, 'reject', 'Stale')).toMatchObject({ ok: true, value: { status: 'rejected', reason: 'Stale' } });

    expect(await gov.propose(await as('vera@northwind'), lowerThreshold, '')).toMatchObject({ ok: false, status: 403 });
    expect(await gov.propose(await as('ada@ops'), 'widgets: nope', '')).toMatchObject({ ok: false, status: 422 });
    expect(await gov.propose(await as('ada@ops'), cardForSupport, '')).toMatchObject({ ok: false, status: 422, reason: 'This is the version already in force.' });
    expect(await gov.list(await as('sam@northwind'))).toMatchObject({ ok: false, status: 403 });
  });

  it('lets one approver go back to a version that was in force, and nothing else', async () => {
    const p = await gov.propose(await as('ada@ops'), cardForSupport, '');
    if (!p.ok) throw new Error(p.reason);
    await gov.decide(await as('lin@ops'), p.value.id, 'approve');
    const list = await gov.list(await as('ada@ops'));
    if (!list.ok) throw new Error(list.reason);
    expect(list.value.versions.map((v) => v.via)).toEqual(['approved', 'initial']);
    const initial = list.value.versions[1]!.hash;

    expect(await gov.rollback(await as('ada@ops'), initial)).toMatchObject({ ok: false, status: 403 });
    expect(await gov.rollback(await as('lin@ops'), 'f'.repeat(64))).toMatchObject({ ok: false, status: 404 });
    expect(await gov.rollback(await as('lin@ops'), initial)).toMatchObject({ ok: true, value: { via: 'rollback' } });
    expect(await samSeesCard()).toBe(false);
    expect(engine.manifestHash()).toBe(initial);
  });

  it('after a restart, takes on the approved version instead of the file it booted from', async () => {
    const p = await gov.propose(await as('ada@ops'), cardForSupport, '');
    if (!p.ok) throw new Error(p.reason);
    await gov.decide(await as('lin@ops'), p.value.id, 'approve');
    await build(text); // a new process on the same store, booting from the old file
    expect(await samSeesCard()).toBe(true);
    expect((await gov.current()).text).toBe(cardForSupport);
  });

  it('does not apply a proposal whose stored text was altered', async () => {
    const p = await gov.propose(await as('ada@ops'), cardForSupport, '');
    if (!p.ok) throw new Error(p.reason);
    await store.putSnapshot(p.value.hash, { manifest: lowerThreshold });
    expect(await gov.decide(await as('lin@ops'), p.value.id, 'approve')).toMatchObject({ ok: false, status: 409, reason: expect.stringContaining('altered') });
    expect(await samSeesCard()).toBe(false);
  });
});
