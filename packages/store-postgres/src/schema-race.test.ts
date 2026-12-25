// Several proxies starting together against one real Postgres (POSTGRES_URL; CI runs one): each runs the
// schema at once, and none may fail. Without the lock in SCHEMA_SQL, the losers got "duplicate key ...
// pg_namespace_nspname_index" or "tuple concurrently updated" and exited.
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createPostgresStore, fromPgPool } from './index';

const url = process.env.POSTGRES_URL;

describe.skipIf(url === undefined)('Postgres schema setup', () => {
  it('lets six proxies start at once on a fresh database', async () => {
    for (let round = 0; round < 5; round++) {
      const admin = new pg.Client(url);
      await admin.connect();
      await admin.query('DROP SCHEMA IF EXISTS cordon CASCADE');
      await admin.end();
      const pools = Array.from({ length: 6 }, () => new pg.Pool({ connectionString: url, max: 2 }));
      try {
        const results = await Promise.allSettled(pools.map((p) => createPostgresStore(fromPgPool(p))));
        expect(results.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason))).toEqual([]);
      } finally {
        await Promise.all(pools.map((p) => p.end()));
      }
    }
  }, 60_000);
});
