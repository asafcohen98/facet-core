// Postgres store. Tenant-scoped queries run in a transaction that first sets `facet.tenant_id`
// from the verified session; FORCE ROW LEVEL SECURITY makes Postgres refuse any row of another
// tenant even if a query forgot its WHERE clause.
import pg from 'pg';
import { chainNext, GENESIS_HASH, type AuditEntry, type AuditEvent } from '../core/audit';
import type { Approval, ApprovalStatus } from '../core/approvals';
import type { EncryptedSecret } from '../core/kms';
import type { GatewayStore, Tenant, Vendor } from './types';

type Client = pg.PoolClient;

const TENANT_COLUMNS = 'id, vendor_id, name, data_residency, tier';
interface TenantRow { id: string; vendor_id: string; name: string; data_residency: string; tier: string }
const toTenant = (t: TenantRow): Tenant => ({ id: t.id, vendorId: t.vendor_id, name: t.name, dataResidency: t.data_residency, tier: t.tier });

/**
 * An idle pooled connection can die (database restart, failover, admin termination). pg then emits
 * `error` on the pool, and an unhandled `error` event would crash the process. The pool has already
 * dropped that client and the next query reconnects, so this only reports it.
 */
export function watchPool(pool: pg.Pool, onError: (e: Error) => void = (e) => { process.emitWarning(`postgres idle client error: ${e.message}`); }): pg.Pool {
  if (pool.listenerCount('error') === 0) pool.on('error', onError);
  return pool;
}

export class PostgresStore implements GatewayStore {
  /**
   * @param pool connection as `facet_app` (row-level security applies)
   * @param admin connection for provisioning only (vendors, tenants, secrets); optional
   */
  constructor(readonly pool: pg.Pool, private readonly admin?: pg.Pool) {
    watchPool(pool);
    if (admin !== undefined) watchPool(admin);
  }

  static connect(url: string, adminUrl?: string): PostgresStore {
    const opts = { idleTimeoutMillis: 30_000, statement_timeout: 5_000 };
    return new PostgresStore(
      new pg.Pool({ connectionString: url, max: 10, ...opts }),
      adminUrl === undefined ? undefined : new pg.Pool({ connectionString: adminUrl, ...opts, max: 2 }),
    );
  }

  get #adminPool(): pg.Pool {
    if (this.admin === undefined) throw new Error('provisioning needs the admin database connection');
    return this.admin;
  }

  /** Runs `fn` in a transaction scoped to one tenant. */
  async #tenant<T>(tenantId: string, fn: (c: Client) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('facet.tenant_id', $1, true)", [tenantId]);
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async vendorByKeyHash(keyHash: string): Promise<Vendor | undefined> {
    const r = await this.pool.query<{ id: string; name: string }>('SELECT id, name FROM vendors WHERE key_hash = $1', [keyHash]);
    return r.rows[0];
  }

  async tenantOfVendor(vendorId: string, tenantId: string): Promise<Tenant | undefined> {
    if (!UUID.test(tenantId)) return undefined;
    const r = await this.pool.query<TenantRow>(`SELECT ${TENANT_COLUMNS} FROM tenants WHERE id = $1 AND vendor_id = $2`, [tenantId, vendorId]);
    return r.rows[0] === undefined ? undefined : toTenant(r.rows[0]);
  }

  async getTenant(tenantId: string): Promise<Tenant | undefined> {
    if (!UUID.test(tenantId)) return undefined;
    const r = await this.pool.query<TenantRow>(`SELECT ${TENANT_COLUMNS} FROM tenants WHERE id = $1`, [tenantId]);
    return r.rows[0] === undefined ? undefined : toTenant(r.rows[0]);
  }

  getSecret(tenantId: string, name: string): Promise<EncryptedSecret | undefined> {
    return this.#tenant(tenantId, async (c) => {
      const r = await c.query<{ secret: EncryptedSecret }>('SELECT secret FROM tenant_secrets WHERE tenant_id = $1 AND name = $2', [tenantId, name]);
      return r.rows[0]?.secret;
    });
  }

  appendAudit(event: AuditEvent): Promise<AuditEntry> {
    return this.#tenant(event.tenantId, async (c) => {
      await c.query('INSERT INTO audit_heads (tenant_id, seq, hash) VALUES ($1, 0, $2) ON CONFLICT (tenant_id) DO NOTHING', [event.tenantId, GENESIS_HASH]);
      const head = (await c.query<{ seq: string; hash: string }>('SELECT seq, hash FROM audit_heads WHERE tenant_id = $1 FOR UPDATE', [event.tenantId])).rows[0];
      if (head === undefined) throw new Error('audit head missing');
      const seq = Number(head.seq);
      const entry = chainNext(seq === 0 ? undefined : { seq, hash: head.hash }, event);
      await c.query('INSERT INTO audit_entries (tenant_id, seq, entry, hash) VALUES ($1, $2, $3, $4)', [event.tenantId, entry.seq, JSON.stringify(entry), entry.hash]);
      await c.query('UPDATE audit_heads SET seq = $2, hash = $3 WHERE tenant_id = $1', [event.tenantId, entry.seq, entry.hash]);
      return entry;
    });
  }

  listAudit(tenantId: string, opts: { afterSeq?: number; limit: number }): Promise<AuditEntry[]> {
    return this.#tenant(tenantId, async (c) => {
      const r = await c.query<{ entry: AuditEntry }>(
        'SELECT entry FROM audit_entries WHERE tenant_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
        [tenantId, opts.afterSeq ?? 0, opts.limit],
      );
      return r.rows.map((x) => x.entry);
    });
  }

  createApproval(a: Approval): Promise<void> {
    return this.#tenant(a.tenantId, async (c) => {
      await c.query('INSERT INTO approvals (tenant_id, id, status, record) VALUES ($1, $2, $3, $4)', [a.tenantId, a.id, a.status, JSON.stringify(a)]);
    });
  }

  getApproval(tenantId: string, id: string): Promise<Approval | undefined> {
    if (!UUID.test(id)) return Promise.resolve(undefined);
    return this.#tenant(tenantId, async (c) => {
      const r = await c.query<{ record: Approval }>('SELECT record FROM approvals WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
      return r.rows[0]?.record;
    });
  }

  listApprovals(tenantId: string, status?: ApprovalStatus): Promise<Approval[]> {
    return this.#tenant(tenantId, async (c) => {
      const r = await c.query<{ record: Approval }>(
        'SELECT record FROM approvals WHERE tenant_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC LIMIT 200',
        [tenantId, status ?? null],
      );
      return r.rows.map((x) => x.record);
    });
  }

  updateApproval(tenantId: string, id: string, expected: ApprovalStatus, next: Approval): Promise<boolean> {
    if (next.tenantId !== tenantId || next.id !== id) return Promise.resolve(false);
    return this.#tenant(tenantId, async (c) => {
      const r = await c.query(
        'UPDATE approvals SET status = $4, record = $5, updated_at = now() WHERE tenant_id = $1 AND id = $2 AND status = $3',
        [tenantId, id, expected, next.status, JSON.stringify(next)],
      );
      return r.rowCount === 1;
    });
  }

  async putVendor(v: Vendor, keyHash: string): Promise<void> {
    await this.#adminPool.query('INSERT INTO vendors (id, name, key_hash) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, key_hash = EXCLUDED.key_hash', [v.id, v.name, keyHash]);
  }

  async putTenant(t: Tenant): Promise<void> {
    await this.#adminPool.query(
      'INSERT INTO tenants (id, vendor_id, name, data_residency, tier) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO UPDATE SET vendor_id = EXCLUDED.vendor_id, name = EXCLUDED.name, data_residency = EXCLUDED.data_residency, tier = EXCLUDED.tier',
      [t.id, t.vendorId, t.name, t.dataResidency, t.tier],
    );
  }

  async putSecret(tenantId: string, name: string, secret: EncryptedSecret): Promise<void> {
    {
      const c = this.#adminPool;
      await c.query(
        'INSERT INTO tenant_secrets (tenant_id, name, secret) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, name) DO UPDATE SET secret = EXCLUDED.secret, updated_at = now()',
        [tenantId, name, JSON.stringify(secret)],
      );
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
    await this.admin?.end();
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
