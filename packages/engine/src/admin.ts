// What a company's admins read, with their own sign-in from the company's IdP: the "what they saw" audit
// log, its verification, and the payload a person was shown. Reading the log is scoped to the admin's
// own tenant unless they hold the all-tenants permission. Opening what a person saw is itself written
// to that tenant's log, because it shows customer data to someone new.
import type { AuthAdapter, Principal } from '@facet/adapters';
import { AuthError } from '@facet/adapters';
import { verifyChain, type AuditEntry, type ChainVerdict } from './audit';
import { GOVERNANCE_CHAIN, PERMISSION_APPROVE, PERMISSION_PROPOSE, type GovernanceResult } from './governance';
import type { Store } from './store';

export const PERMISSION_AUDIT_READ = 'cordon:audit.read';
export const PERMISSION_AUDIT_READ_ALL = 'cordon:audit.read.all';

export interface AdminIdentity {
  readonly userId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly can: { readonly propose: boolean; readonly approve: boolean; readonly readAudit: boolean; readonly readAllTenants: boolean };
  /** The tenants this admin may read: their own, or every known one plus the manifest log. */
  readonly tenants: readonly string[];
}

export interface AuditPage {
  readonly tenant: string;
  /** Newest first. */
  readonly entries: readonly AuditEntry[];
  readonly total: number;
  /** Pass as `before` for the next (older) page; absent on the last page. */
  readonly nextBefore?: number;
  readonly verify: ChainVerdict;
}

export interface AdminReads {
  me(token: string): Promise<GovernanceResult<AdminIdentity>>;
  audit(token: string, q?: { readonly tenant?: string; readonly before?: number; readonly limit?: number }): Promise<GovernanceResult<AuditPage>>;
  /** The payload behind one entry of a tenant's log. */
  snapshot(token: string, q: { readonly tenant?: string; readonly seq: number }): Promise<GovernanceResult<{ readonly entry: AuditEntry; readonly payload: unknown; readonly purged: boolean }>>;
}

export interface AdminReadsDeps {
  readonly auth: AuthAdapter;
  readonly store: Store;
  /** Tenants an all-tenants admin can pick from. */
  readonly tenants?: () => readonly string[] | Promise<readonly string[]>;
  readonly clock?: () => number;
}

const TENANT = /^[A-Za-z0-9._:@-]{1,128}$/;
export const DEFAULT_AUDIT_PAGE = 100;
const MAX_AUDIT_PAGE = 500;

export function createAdminReads(d: AdminReadsDeps): AdminReads {
  const now = d.clock ?? Date.now;
  const principal = async (token: string): Promise<Principal | undefined> => {
    try {
      return await d.auth.verify(token);
    } catch (e) {
      if (e instanceof AuthError) return undefined;
      throw e;
    }
  };
  const allows = async (p: Principal, permission: string) => (await d.auth.check(p, permission, undefined, { bypassCache: true })).allow;

  /** Which tenant's log this admin may read for this request. */
  const scope = async (token: string, wanted: string | undefined): Promise<GovernanceResult<{ p: Principal; tenant: string }>> => {
    const p = await principal(token);
    if (p === undefined) return { ok: false, status: 401, reason: 'Sign in again.' };
    const tenant = wanted ?? p.tenantId;
    if (!TENANT.test(tenant)) return { ok: false, status: 400, reason: 'Unknown tenant.' };
    if (tenant === p.tenantId && (await allows(p, PERMISSION_AUDIT_READ))) return { ok: true, value: { p, tenant } };
    if (await allows(p, PERMISSION_AUDIT_READ_ALL)) return { ok: true, value: { p, tenant } };
    return { ok: false, status: 403, reason: tenant === p.tenantId ? `You need ${PERMISSION_AUDIT_READ}.` : `Reading another tenant's log needs ${PERMISSION_AUDIT_READ_ALL}.` };
  };

  return {
    async me(token) {
      const p = await principal(token);
      if (p === undefined) return { ok: false, status: 401, reason: 'Sign in again.' };
      const [propose, approve, readAudit, readAllTenants] = await Promise.all([PERMISSION_PROPOSE, PERMISSION_APPROVE, PERMISSION_AUDIT_READ, PERMISSION_AUDIT_READ_ALL].map((perm) => allows(p, perm)));
      if (!(propose === true || approve === true || readAudit === true || readAllTenants === true)) return { ok: false, status: 403, reason: 'This account has no Cordon admin permissions.' };
      const known = readAllTenants === true ? [...new Set([...((await d.tenants?.()) ?? []), p.tenantId, GOVERNANCE_CHAIN])] : readAudit === true ? [p.tenantId] : [];
      return {
        ok: true,
        value: { userId: p.userId, tenantId: p.tenantId, roles: [...p.roles], can: { propose: propose === true, approve: approve === true, readAudit: readAudit === true || readAllTenants === true, readAllTenants: readAllTenants === true }, tenants: known },
      };
    },

    async audit(token, q = {}) {
      const s = await scope(token, q.tenant);
      if (!s.ok) return s;
      const all = await d.store.listAudit(s.value.tenant);
      const limit = Math.min(Math.max(1, Math.floor(q.limit ?? DEFAULT_AUDIT_PAGE)), MAX_AUDIT_PAGE);
      const older = q.before === undefined ? all : all.filter((e) => e.seq < (q.before ?? 0));
      const page = older.slice(-limit).reverse();
      const last = page.at(-1);
      return {
        ok: true,
        value: { tenant: s.value.tenant, entries: page, total: all.length, ...(last !== undefined && last.seq > 1 && older.length > limit ? { nextBefore: last.seq } : {}), verify: verifyChain(all, s.value.tenant) },
      };
    },

    async snapshot(token, q) {
      const s = await scope(token, q.tenant);
      if (!s.ok) return s;
      const { p, tenant } = s.value;
      const entry = (await d.store.listAudit(tenant)).find((e) => e.seq === q.seq);
      if (entry?.snapshot === undefined) return { ok: false, status: 404, reason: 'That entry has no recorded payload.' };
      const payload = await d.store.getSnapshot(entry.snapshot);
      // Showing what a person saw to an admin is itself an event in that tenant's log.
      await d.store.appendAudit({
        tenantId: tenant, at: new Date(now()).toISOString(), actor: { userId: p.userId, roles: [...p.roles] }, kind: 'audit.snapshot.view',
        widget: entry.widget, outcome: 'viewed', rule: 'admin:snapshot-view', surface: 'admin',
        context: { seq: entry.seq, viewerTenant: p.tenantId, purged: payload === undefined },
      });
      return { ok: true, value: { entry, payload: payload ?? null, purged: payload === undefined } };
    },
  };
}
