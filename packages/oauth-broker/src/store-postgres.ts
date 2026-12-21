// The OAuth broker's state in Postgres, so several broker instances can run side by side: registered
// clients, sign-ins in progress, one-time codes and refresh tokens (by hash only), used refresh tokens
// and revoked sign-ins. Every "take" is one DELETE … RETURNING, so a code or a refresh token is handed
// out once even when two instances race for it.
import type { BrokerStore, IssuedCode, PendingAuthorization, RefreshGrant, RegisteredClient, UpstreamRequest } from './store';

/** Anything that runs a query: a pg Pool, or PGlite in tests. */
export interface BrokerDb {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
  /** Runs several statements (the schema). Defaults to query(). */
  exec?(sql: string): Promise<unknown>;
}

export const BROKER_SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS cordon;
CREATE TABLE IF NOT EXISTS cordon.broker_items (
  kind text NOT NULL,
  key text NOT NULL,
  value jsonb NOT NULL,
  expires_at bigint,
  family text,
  PRIMARY KEY (kind, key)
);
CREATE INDEX IF NOT EXISTS broker_items_family ON cordon.broker_items (family) WHERE family IS NOT NULL;
CREATE TABLE IF NOT EXISTS cordon.broker_used_refresh (hash text PRIMARY KEY, family text NOT NULL, used_at bigint NOT NULL);
CREATE TABLE IF NOT EXISTS cordon.broker_revoked_families (family text PRIMARY KEY, revoked_at bigint NOT NULL);
`;

type Kind = 'client' | 'pending' | 'upstream' | 'code' | 'refresh';
const parse = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

export async function createPostgresBrokerStore(db: BrokerDb, opts: { clock?: () => number; maxClients?: number; migrate?: boolean } = {}): Promise<BrokerStore> {
  if (opts.migrate !== false) await (db.exec === undefined ? db.query(BROKER_SCHEMA_SQL) : db.exec(BROKER_SCHEMA_SQL));
  const now = opts.clock ?? Date.now;
  const maxClients = opts.maxClients ?? 10_000;
  const q: BrokerDb['query'] = (text, params) => db.query(text, params);

  const put = async (kind: Kind, key: string, value: unknown, expiresAt?: number, family?: string) => {
    await q(
      'INSERT INTO cordon.broker_items (kind, key, value, expires_at, family) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (kind, key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, family = EXCLUDED.family',
      [kind, key, JSON.stringify(value), expiresAt ?? null, family ?? null],
    );
  };
  /** Hands an item out once: deleted in the same statement that reads it, and only if it has not expired. */
  const take = async <T>(kind: Kind, key: string): Promise<T | undefined> => {
    const row = (await q<{ value: unknown; expires_at: string | number | null }>('DELETE FROM cordon.broker_items WHERE kind = $1 AND key = $2 RETURNING value, expires_at', [kind, key])).rows[0];
    if (row === undefined) return undefined;
    if (row.expires_at !== null && Number(row.expires_at) < now()) return undefined;
    return parse<T>(row.value);
  };
  const sweep = async () => {
    await q('DELETE FROM cordon.broker_items WHERE expires_at IS NOT NULL AND expires_at < $1', [now()]);
    await q('DELETE FROM cordon.broker_used_refresh WHERE used_at < $1', [now() - 30 * 24 * 3600_000]);
  };

  return {
    async putClient(c: RegisteredClient) {
      await sweep();
      const n = Number((await q<{ n: string | number }>("SELECT count(*) AS n FROM cordon.broker_items WHERE kind = 'client'")).rows[0]?.n ?? 0);
      if (n >= maxClients) return false;
      await put('client', c.clientId, c);
      return true;
    },
    async getClient(id) {
      const row = (await q<{ value: unknown }>("SELECT value FROM cordon.broker_items WHERE kind = 'client' AND key = $1", [id])).rows[0];
      return row === undefined ? undefined : parse<RegisteredClient>(row.value);
    },
    putPending: (id, p: PendingAuthorization) => put('pending', id, p, p.expiresAt),
    takePending: (id) => take<PendingAuthorization>('pending', id),
    putUpstream: (s, u: UpstreamRequest) => put('upstream', s, u, u.expiresAt),
    takeUpstream: (s) => take<UpstreamRequest>('upstream', s),
    putCode: (h, c: IssuedCode) => put('code', h, c, c.expiresAt),
    takeCode: (h) => take<IssuedCode>('code', h),
    putRefresh: (h, r: RefreshGrant) => put('refresh', h, r, r.expiresAt, r.family),
    async takeRefresh(h) {
      const r = await take<RefreshGrant>('refresh', h);
      if (r !== undefined) await q('INSERT INTO cordon.broker_used_refresh (hash, family, used_at) VALUES ($1, $2, $3) ON CONFLICT (hash) DO NOTHING', [h, r.family, now()]);
      return r;
    },
    async revokeFamilyOf(h) {
      const used = (await q<{ family: string }>('SELECT family FROM cordon.broker_used_refresh WHERE hash = $1', [h])).rows[0];
      if (used === undefined) return;
      await q('INSERT INTO cordon.broker_revoked_families (family, revoked_at) VALUES ($1, $2) ON CONFLICT (family) DO NOTHING', [used.family, now()]);
      await q("DELETE FROM cordon.broker_items WHERE kind = 'refresh' AND family = $1", [used.family]);
    },
    async familyRevoked(f) {
      return (await q('SELECT 1 FROM cordon.broker_revoked_families WHERE family = $1', [f])).rows.length > 0;
    },
  };
}
