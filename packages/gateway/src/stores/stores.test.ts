// One contract, two implementations. Memory always runs; Postgres + Redis run when
// FACET_TEST_DATABASE_ADMIN_URL and FACET_TEST_REDIS_URL are set (CI and `pnpm test:db`), each
// against a fresh throwaway database.
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyChain, type AuditEvent } from '../core/audit';
import { requestHash, type Approval } from '../core/approvals';
import { LocalFileKms, encryptSecret } from '../core/kms';
import { MemoryRateLimiter, type RateLimiter } from '../core/ratelimit';
import { MemorySessionState, MemoryStore } from './memory';
import { enableAppRole, migrate } from './migrate';
import { PostgresStore, watchPool } from './postgres';
import { RedisRateLimiter, RedisSessionState, connectRedis, type RedisClient } from './redis';
import type { GatewayStore, SessionState } from './types';

const MIGRATIONS = fileURLToPath(new URL('../../../../db/migrations', import.meta.url));
const ADMIN_URL = process.env.FACET_TEST_DATABASE_ADMIN_URL;
const REDIS_URL = process.env.FACET_TEST_REDIS_URL;
const live = ADMIN_URL !== undefined && REDIS_URL !== undefined;

const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

interface Impl {
  store: GatewayStore;
  sessions: SessionState;
  limiter: RateLimiter;
  teardown: () => Promise<void>;
  /** Postgres only: raw app-role and admin pools for RLS checks. */
  pools?: { app: pg.Pool; admin: pg.Pool };
}

async function memoryImpl(): Promise<Impl> {
  return { store: new MemoryStore(), sessions: new MemorySessionState(), limiter: new MemoryRateLimiter(), teardown: () => Promise.resolve() };
}

async function liveImpl(): Promise<Impl> {
  const adminUrl = new URL(ADMIN_URL ?? '');
  const db = `facet_test_${randomBytes(6).toString('hex')}`;
  const quiet = () => undefined; // the forced DROP DATABASE below terminates idle connections
  const root = watchPool(new pg.Pool({ connectionString: adminUrl.toString(), max: 1 }), quiet);
  await root.query(`CREATE DATABASE ${db}`);
  const dbAdminUrl = new URL(adminUrl);
  dbAdminUrl.pathname = `/${db}`;
  const admin = watchPool(new pg.Pool({ connectionString: dbAdminUrl.toString(), max: 2 }), quiet);
  await migrate(admin, MIGRATIONS);
  // Roles are cluster-wide: changing facet_app's password here would lock out a running gateway. Log in as
  // the admin and SET ROLE facet_app instead; row-level security and grants apply exactly as for a login.
  const asAppRole = (pool: pg.Pool): pg.Pool => {
    pool.on('connect', (c) => { c.query('SET ROLE facet_app').catch(() => undefined); });
    return watchPool(pool, quiet);
  };
  const store = new PostgresStore(asAppRole(new pg.Pool({ connectionString: dbAdminUrl.toString(), max: 4 })), watchPool(new pg.Pool({ connectionString: dbAdminUrl.toString(), max: 2 }), quiet));
  const redis: RedisClient = await connectRedis(REDIS_URL ?? '');
  const app = asAppRole(new pg.Pool({ connectionString: dbAdminUrl.toString(), max: 2 }));
  return {
    store,
    sessions: new RedisSessionState(redis),
    limiter: new RedisRateLimiter(redis),
    pools: { app, admin },
    teardown: async () => {
      await store.close();
      await app.end();
      await admin.end();
      await redis.close();
      await root.query(`DROP DATABASE ${db} WITH (FORCE)`);
      await root.end();
    },
  };
}

const impls: [string, () => Promise<Impl>][] = [['memory', memoryImpl]];
if (live) impls.push(['postgres+redis', liveImpl]);
else it.skip('postgres+redis contract (set FACET_TEST_DATABASE_ADMIN_URL and FACET_TEST_REDIS_URL)', () => undefined);

const event = (tenantId: string, action: string): AuditEvent => ({
  tenantId, at: new Date().toISOString(), actor: { type: 'user', id: 'ana', role: 'analyst' }, action, decision: 'allow', rule: 'test', target: { upstream: 'halvard', path: '/hosts' },
});

const approval = (tenantId: string, status: Approval['status'] = 'pending'): Approval => {
  const req = {
    tenantId, upstream: 'halvard', operationId: 'isolateHost', label: 'Isolate host', element: 'halvard.hosts', pathParams: { id: 'hst_1' },
    body: { reason: 'r' }, requestedBy: { userId: 'ana', role: 'analyst' }, requestedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(), approvers: ['soc-lead'], rule: 'policy:halvard#isolateHost',
  };
  return { ...req, id: randomUUID(), requestHash: requestHash(req), status };
};

describe.each(impls)('%s store', (_name, factory) => {
  let impl: Impl;
  beforeAll(async () => {
    impl = await factory();
    const s = impl.store;
    await s.putVendor({ id: V1, name: 'Halvard' }, 'a'.repeat(64));
    await s.putVendor({ id: V2, name: 'Other vendor' }, 'b'.repeat(64));
    await s.putTenant({ id: A, vendorId: V1, name: 'Acme Bank', dataResidency: 'eu-west', tier: 'enterprise' });
    await s.putTenant({ id: B, vendorId: V2, name: 'Borealis', dataResidency: 'us-east', tier: 'standard' });
  }, 60_000);
  afterAll(async () => impl.teardown());

  it('finds vendors by key hash and tenants only through their own vendor', async () => {
    expect(await impl.store.vendorByKeyHash('a'.repeat(64))).toEqual({ id: V1, name: 'Halvard' });
    expect(await impl.store.vendorByKeyHash('c'.repeat(64))).toBeUndefined();
    expect(await impl.store.tenantOfVendor(V1, A)).toMatchObject({ id: A, name: 'Acme Bank' });
    expect(await impl.store.tenantOfVendor(V1, B)).toBeUndefined();
    expect(await impl.store.tenantOfVendor(V1, 'not-a-uuid')).toBeUndefined();
  });

  it("reads a session's own tenant with its plan and residency", async () => {
    expect(await impl.store.getTenant(A)).toEqual({ id: A, vendorId: V1, name: 'Acme Bank', dataResidency: 'eu-west', tier: 'enterprise' });
    expect(await impl.store.getTenant(B)).toMatchObject({ tier: 'standard', dataResidency: 'us-east' });
    expect(await impl.store.getTenant('not-a-uuid')).toBeUndefined();
  });

  it('keeps secrets per tenant', async () => {
    const kms = LocalFileKms.fromKey(randomBytes(32));
    await impl.store.putSecret(A, 'halvard', await encryptSecret(kms, A, 'halvard', 'key-a'));
    expect(await impl.store.getSecret(A, 'halvard')).toMatchObject({ v: 1 });
    expect(await impl.store.getSecret(B, 'halvard')).toBeUndefined();
  });

  it('appends a valid chain per tenant, even under concurrent writes', async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => impl.store.appendAudit(event(A, `a${String(i)}`))));
    await impl.store.appendAudit(event(B, 'b0'));
    const a = await impl.store.listAudit(A, { limit: 100 });
    expect(a.map((e) => e.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(verifyChain(a, A)).toMatchObject({ ok: true, count: 25 });
    const b = await impl.store.listAudit(B, { limit: 100 });
    expect(b).toHaveLength(1);
    expect(verifyChain(b, B)).toMatchObject({ ok: true, count: 1 });
    expect(await impl.store.listAudit(A, { afterSeq: 20, limit: 3 })).toHaveLength(3);
  });

  it('lets exactly one concurrent decision win (compare-and-set)', async () => {
    const p = approval(A);
    await impl.store.createApproval(p);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => impl.store.updateApproval(A, p.id, 'pending', { ...p, status: 'approved', note: String(i) })),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await impl.store.getApproval(A, p.id))?.status).toBe('approved');
  });

  it('scopes approvals to their tenant', async () => {
    const pb = approval(B);
    await impl.store.createApproval(pb);
    expect(await impl.store.getApproval(A, pb.id)).toBeUndefined();
    expect(await impl.store.updateApproval(A, pb.id, 'pending', { ...pb, tenantId: A, status: 'approved' })).toBe(false);
    expect((await impl.store.listApprovals(A)).some((x) => x.id === pb.id)).toBe(false);
    expect((await impl.store.getApproval(B, pb.id))?.status).toBe('pending');
    expect((await impl.store.listApprovals(B, 'pending')).map((x) => x.id)).toContain(pb.id);
  });

  it('revokes sessions until they expire', async () => {
    const jti = randomUUID();
    expect(await impl.sessions.isRevoked(jti)).toBe(false);
    await impl.sessions.revoke(jti, Math.floor(Date.now() / 1000) + 60);
    expect(await impl.sessions.isRevoked(jti)).toBe(true);
  });

  it('counts rate limits per key', async () => {
    const k = `t-${randomUUID()}`;
    const hits = [];
    for (let i = 0; i < 4; i++) hits.push(await impl.limiter.hit(k, 3, 10_000));
    expect(hits.map((h) => h.allowed)).toEqual([true, true, true, false]);
    expect(hits[3]?.resetMs).toBeGreaterThan(0);
  });
});

describe.runIf(live)('postgres: the database itself enforces isolation', () => {
  let impl: Impl;
  beforeAll(async () => {
    impl = await liveImpl();
    await impl.store.putVendor({ id: V1, name: 'Halvard' }, 'a'.repeat(64));
    await impl.store.putTenant({ id: A, vendorId: V1, name: 'Acme Bank', dataResidency: 'eu-west', tier: 'enterprise' });
    await impl.store.putTenant({ id: B, vendorId: V1, name: 'Borealis', dataResidency: 'eu-west', tier: 'standard' });
    await impl.store.appendAudit(event(A, 'secret-a'));
    await impl.store.createApproval(approval(A));
  }, 60_000);
  afterAll(async () => impl.teardown());

  const asTenant = async (tenant: string | null, sql: string, params: unknown[] = []) => {
    const c = await (impl.pools?.app ?? (() => { throw new Error('no pool'); })()).connect();
    try {
      await c.query('BEGIN');
      if (tenant !== null) await c.query("SELECT set_config('facet.tenant_id', $1, true)", [tenant]);
      return await c.query(sql, params);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  };

  it('the app role is not a superuser and cannot bypass row-level security', async () => {
    const r = await asTenant(null, "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('returns no rows without a tenant, and none of tenant A as tenant B, even when asked by id', async () => {
    for (const table of ['audit_entries', 'approvals', 'audit_heads']) {
      expect((await asTenant(null, `SELECT * FROM ${table}`)).rowCount, table).toBe(0);
      expect((await asTenant(B, `SELECT * FROM ${table} WHERE tenant_id = $1`, [A])).rowCount, table).toBe(0);
      expect((await asTenant(A, `SELECT * FROM ${table} WHERE tenant_id = $1`, [A])).rowCount, table).toBeGreaterThan(0);
    }
  });

  it('refuses writes into another tenant', async () => {
    await expect(asTenant(B, "INSERT INTO audit_entries (tenant_id, seq, entry, hash) VALUES ($1, 999, '{}', 'x')", [A])).rejects.toThrow(/row-level security/);
  });

  it('the audit log is append-only for the app and protected by a trigger for the admin', async () => {
    await expect(asTenant(A, "UPDATE audit_entries SET hash = 'x'")).rejects.toThrow(/permission denied/);
    await expect(asTenant(A, 'DELETE FROM audit_entries')).rejects.toThrow(/permission denied/);
    await expect(impl.pools?.admin.query("UPDATE audit_entries SET hash = 'x'")).rejects.toThrow(/append-only/);
  });

  it('the app role cannot read or write provisioning tables beyond what it needs', async () => {
    await expect(asTenant(A, "INSERT INTO vendors (id, name, key_hash) VALUES ($1, 'x', $2)", [randomUUID(), 'd'.repeat(64)])).rejects.toThrow(/permission denied/);
    await expect(asTenant(A, "INSERT INTO tenant_secrets (tenant_id, name, secret) VALUES ($1, 'x', '{}')", [A])).rejects.toThrow(/permission denied/);
  });

  it('the app role password must be long, and is checked before touching the database', async () => {
    await expect(enableAppRole({} as pg.Pool, 'short')).rejects.toThrow(/16 characters/);
  });

  it('migrations are idempotent', async () => {
    expect(await migrate(impl.pools?.admin ?? (() => { throw new Error('no pool'); })(), MIGRATIONS)).toEqual([]);
  });
});
