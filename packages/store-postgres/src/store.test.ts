// The Postgres store on a real (embedded) Postgres: the chain, append-only rows, replay protection,
// approvals compare-and-set, and the engine running on it end to end.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { createMockAuth, createMockBilling, createMockFlags, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_USERS } from '@facet/adapters';
import { createEngine, generatePem, loadSigningKeys, verifyChain, type Approval, type AuditEvent, type Store } from '@facet/engine';
import { loadManifest } from '@facet/manifest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPostgresStore, type Db } from './index';

let pg: PGlite;
let store: Store;
const wrap = (p: PGlite): Db => ({
  query: (text, params) => p.query(text, params),
  exec: (sql) => p.exec(sql),
  transaction: (fn) => p.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) })),
});

beforeEach(async () => {
  pg = new PGlite();
  store = await createPostgresStore(wrap(pg));
});

const event = (tenantId: string, n: number): AuditEvent => ({
  tenantId, at: new Date(Date.UTC(2026, 11, 21, 9, 0, n)).toISOString(), actor: { userId: 'sam@northwind', roles: ['support'] },
  kind: 'render', widget: 'invoices', outcome: 'rendered', rule: 'manifest:invoices#render', context: { flags: { refunds_v2: true }, n }, surface: 'test',
});

describe('Postgres store', () => {
  it('keeps one verifiable chain per tenant, also under concurrent writes', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.appendAudit(event(i % 2 === 0 ? 'northwind' : 'globex', i))));
    const northwind = await store.listAudit('northwind');
    expect(northwind.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(verifyChain(northwind, 'northwind')).toMatchObject({ ok: true, count: 10 });
    expect(verifyChain(await store.listAudit('globex'), 'globex')).toMatchObject({ ok: true, count: 10 });
  });

  it('keeps counting past the tenth entry (the head is found by number, not as text)', async () => {
    for (let i = 0; i < 25; i++) await store.appendAudit(event('northwind', i));
    const log = await store.listAudit('northwind');
    expect(log.map((e) => e.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(verifyChain(log, 'northwind')).toMatchObject({ ok: true, count: 25 });
  });

  it('refuses to update or delete an audit row, and a row edited behind its back no longer verifies', async () => {
    for (let i = 0; i < 3; i++) await store.appendAudit(event('northwind', i));
    await expect(pg.query(`UPDATE cordon.audit SET entry = jsonb_set(entry, '{outcome}', '"blocked"') WHERE seq = 2`)).rejects.toThrow(/append-only/);
    await expect(pg.query('DELETE FROM cordon.audit WHERE seq = 2')).rejects.toThrow(/append-only/);

    await pg.exec('ALTER TABLE cordon.audit DISABLE TRIGGER audit_append_only');
    await pg.query(`UPDATE cordon.audit SET entry = jsonb_set(entry, '{outcome}', '"blocked"') WHERE seq = 2`);
    expect(verifyChain(await store.listAudit('northwind'), 'northwind')).toMatchObject({ ok: false, brokenAt: 2 });
  });

  it('stores snapshots, refuses a replayed capability, and decides an approval once', async () => {
    await store.putSnapshot('h1', { rows: [{ number: 'NW-1001' }] });
    expect(await store.getSnapshot('h1')).toEqual({ rows: [{ number: 'NW-1001' }] });
    expect(await store.getSnapshot('nope')).toBeUndefined();

    const exp = Date.now() / 1000 + 90;
    expect(await store.consumeCapability('jti-1', exp)).toBe(true);
    expect(await store.consumeCapability('jti-1', exp)).toBe(false);

    const a = { tenantId: 'northwind', id: 'a1', status: 'pending', requestedAt: '2026-12-21T09:00:00Z', requestHash: 'x' } as unknown as Approval;
    await store.createApproval(a);
    expect((await store.listApprovals('northwind')).map((x) => x.id)).toEqual(['a1']);
    expect(await store.updateApproval('northwind', 'a1', 'pending', { ...a, status: 'approved' })).toBe(true);
    expect(await store.updateApproval('northwind', 'a1', 'pending', { ...a, status: 'rejected' })).toBe(false);
    expect((await store.getApproval('northwind', 'a1'))?.status).toBe('approved');
  });

  it('runs the engine: a render, a refund, a replay, and the log survives a new store on the same database', async () => {
    const manifest = loadManifest(readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8'));
    const auth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
    const { privatePem, publicPem } = generatePem();
    const engine = createEngine({ manifest, auth, flags: createMockFlags(DEMO_FLAGS), backend: createMockBilling(), keys: await loadSigningKeys(privatePem, publicPem), store });
    const token = await auth.tokenFor('sam@northwind');
    const r = await engine.render({ token, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    const cap = r.payload.rows.find((x) => x.values.number === 'NW-1002')!.actions[0]!.capability;
    expect(await engine.act({ token, capability: cap, input: { amount: 20 }, surface: 'test' })).toMatchObject({ outcome: 'executed' });
    expect(await engine.act({ token, capability: cap, input: { amount: 20 }, surface: 'test' })).toMatchObject({ rule: 'capability:replayed' });

    const reopened = await createPostgresStore(wrap(pg));
    const log = await reopened.listAudit('northwind');
    expect(log.map((e) => e.outcome)).toEqual(['rendered', 'executed', 'blocked']);
    expect(verifyChain(log, 'northwind')).toMatchObject({ ok: true });
    expect(await reopened.getSnapshot(log[0]!.snapshot!)).toMatchObject({ widget: 'invoices' });

    // Retention: the payload goes, the entry and the chain stay.
    expect(await reopened.purgeRenderSnapshots('2000-01-01T00:00:00.000Z')).toBe(0);
    expect(await reopened.purgeRenderSnapshots('2999-01-01T00:00:00.000Z')).toBe(1);
    expect(await reopened.getSnapshot(log[0]!.snapshot!)).toBeUndefined();
    expect(verifyChain(await reopened.listAudit('northwind'), 'northwind')).toMatchObject({ ok: true, count: 3 });
  });
});
