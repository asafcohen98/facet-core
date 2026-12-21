// Two proxy instances on one database: a change made on one re-renders screens on the other, and a
// manifest edited on one is enforced by both.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { createMockAuth, createMockBilling, createMockFlags, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_USERS } from '@facet/adapters';
import { createEngine, generatePem, loadSigningKeys, type ChangeEvent, type Engine } from '@facet/engine';
import { loadManifest } from '@facet/manifest';
import { describe, expect, it, vi } from 'vitest';
import { createPostgresChangeBus, createPostgresStore, type Db, type Listener } from './index';

const text = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const wrap = (p: PGlite): Db => ({
  query: (q, params) => p.query(q, params),
  exec: (sql) => p.exec(sql),
  transaction: (fn) => p.transaction((tx) => fn({ query: (q, params) => tx.query(q, params) })),
});
const pgliteListener = (p: PGlite): Listener => ({ listen: (channel, fn) => p.listen(channel, fn) });

async function twoInstances() {
  const pg = new PGlite();
  const db = wrap(pg);
  const auth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
  const { privatePem, publicPem } = generatePem();
  const keys = await loadSigningKeys(privatePem, publicPem);
  const errors: unknown[] = [];
  const instance = async (): Promise<Engine> => createEngine({
    manifest: loadManifest(text), auth, flags: createMockFlags(DEMO_FLAGS), backend: createMockBilling(), keys,
    store: await createPostgresStore(db),
    changes: await createPostgresChangeBus(db, pgliteListener(pg), { onError: (e) => errors.push(e) }),
    onError: (e) => errors.push(e),
  });
  return { a: await instance(), b: await instance(), auth, pg, errors };
}

// Each test starts an in-process Postgres (PGlite, WebAssembly) and makes an RSA key, which on a
// busy CI runner can take longer than vitest's 5 s default on its own.
describe('Change bus on Postgres', { timeout: 30_000 }, () => {
  it('a role taken away on one instance moves the change version on the other', async () => {
    const { a, b, auth } = await twoInstances();
    const token = await auth.tokenFor('sam@northwind');
    const before = await b.changeVersion(token);
    const seen: ChangeEvent[] = [];
    b.onChange((e) => seen.push(e));
    a.notifyChange('policy', 'northwind');
    await vi.waitFor(() => expect(seen).toEqual([{ reason: 'policy', tenantId: 'northwind' }]));
    const after = await b.changeVersion(token);
    expect(after.ok && before.ok && after.version - before.version).toBe(1);
    // Another tenant's change does not move Northwind's version.
    a.notifyChange('policy', 'globex');
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(await b.changeVersion(token)).toEqual(after);
  });

  it('a manifest edited on one instance is enforced by the other, from the stored snapshot', async () => {
    const { a, b, auth, errors } = await twoInstances();
    const token = await auth.tokenFor('sam@northwind');
    const cardOf = async (e: Engine) => {
      const r = await e.render({ token, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
      if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
      return r.payload.rows[0]!.values.card_last4;
    };
    expect(await cardOf(b)).toBeUndefined();
    const next = text.replace('card_last4:    { label: Card, show: { roles: [finance_manager] }', 'card_last4:    { label: Card, show: { roles: [support, finance_manager] }');
    const seen: ChangeEvent[] = [];
    b.onChange((e) => seen.push(e));
    await a.updateManifest(loadManifest(next), { text: next, actor: { userId: 'admin@console', roles: ['manifest_admin'] }, surface: 'test', tenants: ['northwind'] });
    await vi.waitFor(() => expect(seen.map((e) => e.reason)).toEqual(['manifest']));
    expect(await cardOf(b)).toBe('4242');
    expect(errors).toEqual([]);
  });

  it('drops a malformed notification, and does not load a manifest whose snapshot is missing', async () => {
    const { b, pg, errors } = await twoInstances();
    const seen: ChangeEvent[] = [];
    b.onChange((e) => seen.push(e));
    await pg.query(`SELECT pg_notify('cordon_changes', '{"reason":"drop tables"}')`);
    await pg.query(`SELECT pg_notify('cordon_changes', $1)`, [JSON.stringify({ reason: 'manifest', manifestHash: 'a'.repeat(64) })]);
    // Both instances hear both notifications: each drops the first and refuses the second.
    await vi.waitFor(() => expect(errors).toHaveLength(4));
    expect(errors.map((e) => (e as Error).message).sort()).toEqual([
      'dropped a malformed change notification', 'dropped a malformed change notification',
      'manifest snapshot aaaaaaaaaaaa is missing or does not match its hash', 'manifest snapshot aaaaaaaaaaaa is missing or does not match its hash',
    ]);
    expect(seen).toEqual([]);
  });
});
