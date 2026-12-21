// The broker's store on a real (embedded) Postgres: the same behaviour as the in-memory one, and
// codes and refresh tokens handed out once even when two broker instances share the database.
import { PGlite } from '@electric-sql/pglite';
import { createMemoryBrokerStore, createPostgresBrokerStore, type BrokerStore, type IssuedCode, type RefreshGrant } from '@facet/oauth-broker';
import { describe, expect, it } from 'vitest';
import type { Db } from './index';

const wrap = (p: PGlite): Db => ({
  query: (text, params) => p.query(text, params),
  exec: (sql) => p.exec(sql),
  transaction: (fn) => p.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) })),
});
const clock = 1_000_000;
const user = { sub: 'sam', tenantId: 'acme', roles: ['support'] };
const code = (expiresAt: number): IssuedCode => ({ clientId: 'c1', redirectUri: 'https://claude.ai/cb', codeChallenge: 'x', resource: 'https://mcp.example/mcp', user, expiresAt });
const grant = (family: string): RefreshGrant => ({ clientId: 'c1', user, resource: 'https://mcp.example/mcp', family, expiresAt: clock + 60_000 });

const contract = (name: string, make: () => Promise<BrokerStore>) => describe(name, () => {
  it('keeps clients, and hands a code out once', async () => {
    const s = await make();
    expect(await s.putClient({ clientId: 'c1', name: 'Claude', redirectUris: ['https://claude.ai/cb'], createdAt: clock })).toBe(true);
    expect((await s.getClient('c1'))?.name).toBe('Claude');
    await s.putCode('h1', code(clock + 60_000));
    expect((await s.takeCode('h1'))?.user.sub).toBe('sam');
    expect(await s.takeCode('h1')).toBeUndefined();
  });

  it('a refresh token used twice ends its whole sign-in', async () => {
    const s = await make();
    await s.putRefresh('r1', grant('fam'));
    await s.putRefresh('r2', grant('fam'));
    expect(await s.takeRefresh('r1')).toBeDefined();
    expect(await s.takeRefresh('r1')).toBeUndefined();
    await s.revokeFamilyOf('r1');
    expect(await s.familyRevoked('fam')).toBe(true);
    expect(await s.takeRefresh('r2')).toBeUndefined();
  });
});

contract('memory broker store', async () => createMemoryBrokerStore(() => clock));
contract('Postgres broker store', async () => createPostgresBrokerStore(wrap(new PGlite()), { clock: () => clock }));

describe('two broker instances on one database', () => {
  it('a code races to one of them only', async () => {
    const pg = new PGlite();
    const a = await createPostgresBrokerStore(wrap(pg), { clock: () => clock });
    const b = await createPostgresBrokerStore(wrap(pg), { clock: () => clock });
    await a.putCode('h', code(clock + 60_000));
    const got = await Promise.all([a.takeCode('h'), b.takeCode('h')]);
    expect(got.filter((x) => x !== undefined)).toHaveLength(1);
  });
});
