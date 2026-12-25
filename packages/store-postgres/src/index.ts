// The proxy's Store on Postgres, so the "what they saw" log outlives a restart. The audit table is
// append-only: a trigger refuses UPDATE and DELETE, and each tenant's chain is extended under a lock, so
// two proxies writing at once cannot fork it. Someone who disables the trigger and edits a row is still
// caught, because the hash chain no longer verifies.
import { chainNext, type Approval, type ApprovalStatus, type AuditEntry, type Store } from '@facet/engine';

/** The little of a Postgres client this store needs: node-postgres (Pool) and PGlite both fit. */
export interface Queryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[]; affectedRows?: number; rowCount?: number | null }>;
}
export interface Db extends Queryable {
  /** Runs several statements (the schema). Defaults to query(). */
  exec?(sql: string): Promise<unknown>;
  /** Runs fn in one transaction on one connection. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

// Several proxies starting at once (a deploy, a cold start) run this together. Postgres refuses two
// concurrent CREATE SCHEMA IF NOT EXISTS or CREATE OR REPLACE FUNCTION on the same object, and the loser
// exits. Sent as one string, the statements run as one implicit transaction, so this lock, taken first,
// makes the others wait until the first is done.
export const SCHEMA_SQL = `
SELECT pg_advisory_xact_lock(hashtext('cordon.schema'));
CREATE SCHEMA IF NOT EXISTS cordon;
CREATE TABLE IF NOT EXISTS cordon.audit (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  hash text NOT NULL,
  entry jsonb NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
CREATE OR REPLACE FUNCTION cordon.audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'cordon.audit is append-only';
END $$;
DROP TRIGGER IF EXISTS audit_append_only ON cordon.audit;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON cordon.audit
  FOR EACH ROW EXECUTE FUNCTION cordon.audit_append_only();
CREATE TABLE IF NOT EXISTS cordon.snapshots (
  hash text PRIMARY KEY,
  payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS cordon.used_capabilities (
  jti text PRIMARY KEY,
  expires_at bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS cordon.approvals (
  tenant_id text NOT NULL,
  id text NOT NULL,
  status text NOT NULL,
  requested_at text NOT NULL,
  approval jsonb NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
`;

const changed = (r: { affectedRows?: number; rowCount?: number | null }) => (r.rowCount ?? r.affectedRows ?? 0) > 0;

export async function createPostgresStore(db: Db, opts: { clock?: () => number; migrate?: boolean } = {}): Promise<Store> {
  if (opts.migrate !== false) await (db.exec === undefined ? db.query(SCHEMA_SQL) : db.exec(SCHEMA_SQL));
  const clock = opts.clock ?? Date.now;
  const listeners = new Set<(e: AuditEntry) => void>();

  return {
    async appendAudit(event) {
      const entry = await db.transaction(async (tx) => {
        // One writer per tenant chain at a time, across every proxy sharing this database.
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cordon.audit:${event.tenantId}`]);
        // Sort on the bigint column: an output column named seq (seq::text) would sort "9" after "10".
        const head = (await tx.query<{ head_seq: string; hash: string }>('SELECT a.seq::text AS head_seq, a.hash FROM cordon.audit a WHERE a.tenant_id = $1 ORDER BY a.seq DESC LIMIT 1', [event.tenantId])).rows[0];
        const next = chainNext(head === undefined ? undefined : { seq: Number(head.head_seq), hash: head.hash }, event);
        await tx.query('INSERT INTO cordon.audit (tenant_id, seq, hash, entry) VALUES ($1, $2, $3, $4)', [next.tenantId, next.seq, next.hash, JSON.stringify(next)]);
        return next;
      });
      for (const l of listeners) l(entry);
      return entry;
    },
    async listAudit(tenantId) {
      const rows = (await db.query<{ entry: AuditEntry | string }>('SELECT entry FROM cordon.audit WHERE tenant_id = $1 ORDER BY seq', [tenantId])).rows;
      return rows.map((r) => (typeof r.entry === 'string' ? (JSON.parse(r.entry) as AuditEntry) : r.entry));
    },
    async putSnapshot(hash, payload) {
      await db.query('INSERT INTO cordon.snapshots (hash, payload) VALUES ($1, $2) ON CONFLICT (hash) DO NOTHING', [hash, JSON.stringify(payload)]);
    },
    async getSnapshot(hash) {
      const row = (await db.query<{ payload: unknown }>('SELECT payload FROM cordon.snapshots WHERE hash = $1', [hash])).rows[0];
      return row === undefined ? undefined : typeof row.payload === 'string' ? (JSON.parse(row.payload) as unknown) : row.payload;
    },
    async purgeRenderSnapshots(before) {
      // Render payloads that only entries older than the cut-off point to; manifest snapshots and payloads
      // shown again later stay. The audit rows themselves are never touched.
      const r = await db.query(
        `DELETE FROM cordon.snapshots WHERE hash IN (
           SELECT entry->>'snapshot' FROM cordon.audit WHERE entry->>'kind' = 'render' AND entry->>'at' < $1 AND entry ? 'snapshot'
           EXCEPT
           SELECT entry->>'snapshot' FROM cordon.audit WHERE entry ? 'snapshot' AND (entry->>'kind' <> 'render' OR entry->>'at' >= $1)
         )`,
        [before],
      );
      return r.rowCount ?? r.affectedRows ?? 0;
    },
    async consumeCapability(jti, expiresAt) {
      await db.query('DELETE FROM cordon.used_capabilities WHERE expires_at < $1', [Math.floor(clock() / 1000) - 60]);
      return changed(await db.query('INSERT INTO cordon.used_capabilities (jti, expires_at) VALUES ($1, $2) ON CONFLICT (jti) DO NOTHING', [jti, Math.ceil(expiresAt)]));
    },
    async createApproval(a) {
      await db.query('INSERT INTO cordon.approvals (tenant_id, id, status, requested_at, approval) VALUES ($1, $2, $3, $4, $5)', [a.tenantId, a.id, a.status, a.requestedAt, JSON.stringify(a)]);
    },
    async getApproval(tenantId, id) {
      const row = (await db.query<{ approval: Approval | string }>('SELECT approval FROM cordon.approvals WHERE tenant_id = $1 AND id = $2', [tenantId, id])).rows[0];
      return row === undefined ? undefined : typeof row.approval === 'string' ? (JSON.parse(row.approval) as Approval) : row.approval;
    },
    async listApprovals(tenantId) {
      const rows = (await db.query<{ approval: Approval | string }>('SELECT approval FROM cordon.approvals WHERE tenant_id = $1 ORDER BY requested_at DESC', [tenantId])).rows;
      return rows.map((r) => (typeof r.approval === 'string' ? (JSON.parse(r.approval) as Approval) : r.approval));
    },
    async updateApproval(tenantId, id, expected: ApprovalStatus, next) {
      return changed(await db.query('UPDATE cordon.approvals SET status = $4, approval = $5 WHERE tenant_id = $1 AND id = $2 AND status = $3', [tenantId, id, expected, next.status, JSON.stringify(next)]));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Wraps a node-postgres Pool. */
export function fromPgPool(pool: { query: Queryable['query']; connect(): Promise<Queryable & { release(): void }> }): Db {
  return {
    query: (text, params) => pool.query(text, params),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(client);
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    },
  };
}
export * from './changes';
