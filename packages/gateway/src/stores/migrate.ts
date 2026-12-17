// Applies db/migrations/*.sql in name order, once each, under an advisory lock so several gateway
// replicas starting together do not race.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';

export async function migrate(pool: Pool, dir: string): Promise<string[]> {
  const files = readdirSync(dir).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('facet-migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(join(dir, f), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await client.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${f} failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('facet-migrations'))").catch(() => undefined);
    client.release();
  }
  return applied;
}

/** Lets the facet_app role log in with this password (idempotent). Requires the admin connection. */
export async function enableAppRole(pool: Pool, password: string): Promise<void> {
  if (password.length < 16) throw new Error('the facet_app password must be at least 16 characters');
  const client = await pool.connect();
  try {
    await client.query(`ALTER ROLE facet_app LOGIN PASSWORD ${client.escapeLiteral(password)}`);
  } finally {
    client.release();
  }
}
