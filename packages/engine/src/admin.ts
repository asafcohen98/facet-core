// What admins read, with their own sign-in from the company's IdP. A customer's admin (cordon:audit.read)
// reads their own company's "what they saw" log, verifies it and opens the payload a person was shown,
// usually from inside the vendor's app. The vendor's own staff run Cordon as a backoffice: with
// cordon:usage.read.all they see each customer's counts and health, never the log's entries or payloads.
// Opening what a person saw is itself written to that tenant's log, because it shows data to someone new.
import type { AuthAdapter, Principal } from '@facet/adapters';
import { isDelegate, type Manifest } from '@facet/manifest';
import { AuthError } from '@facet/adapters';
import { verifyChain, type AuditEntry, type ChainVerdict } from './audit';
import { GOVERNANCE_CHAIN, PERMISSION_APPROVE, PERMISSION_PROPOSE, type GovernanceResult } from './governance';
import type { Store } from './store';
import { SignJWT } from 'jose';
import { SIGNING_ALG, type SigningKeys } from './keys';

export const PERMISSION_AUDIT_READ = 'cordon:audit.read';
export const PERMISSION_AUDIT_READ_ALL = 'cordon:audit.read.all';
/** Counts per customer (screens, actions, stops, people) and the stack's health, with no entries or payloads. */
export const PERMISSION_USAGE_READ_ALL = 'cordon:usage.read.all';

export interface AdminIdentity {
  readonly userId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly can: { readonly propose: boolean; readonly approve: boolean; readonly readAudit: boolean; readonly readAllTenants: boolean; readonly readUsage: boolean };
  /** The tenants this admin may read: their own, or every known one (plus the manifest log with cordon:audit.read.all). */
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

/** One part of the company's stack that Cordon depends on, and a cheap way to see that it answers. */
export interface HealthCheck {
  readonly id: string;
  readonly name: string;
  /** What is configured, in a few words ("OIDC", "Postgres"). */
  readonly kind: string;
  check(): Promise<{ readonly status: 'ok' | 'warn' | 'down'; readonly detail: string }>;
}
export interface ComponentHealth { readonly id: string; readonly name: string; readonly kind: string; readonly status: 'ok' | 'warn' | 'down'; readonly detail: string }

/** Cordon's own time per request (total minus backend), for the last requests this instance served. */
export interface LatencyBook {
  record(ms: number): void;
  summary(): { readonly count: number; readonly p50: number; readonly p95: number } | undefined;
}
export function createLatencyBook(size = 1000): LatencyBook {
  const samples: number[] = [];
  return {
    record(ms) {
      if (!Number.isFinite(ms) || ms < 0) return;
      samples.push(ms);
      if (samples.length > size) samples.shift();
    },
    summary() {
      if (samples.length === 0) return undefined;
      const sorted = [...samples].sort((a, b) => a - b);
      const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
      return { count: sorted.length, p50: at(0.5), p95: at(0.95) };
    },
  };
}

/** What a pilot has shown so far for one tenant, from its audit log. */
export interface PilotOverview {
  readonly tenant: string;
  readonly from?: string;
  readonly to?: string;
  readonly totals: { readonly screens: number; readonly actionsRun: number; readonly blocked: number; readonly approvalsRequested: number; readonly people: number };
  readonly topBlocks: readonly { readonly rule: string; readonly count: number }[];
  readonly surfaces: Readonly<Record<string, number>>;
  readonly latency?: { readonly count: number; readonly p50: number; readonly p95: number };
  readonly verify: ChainVerdict;
}

/** The manifest in force, read as who sees which field and what each action needs. */
export interface PolicyView {
  readonly manifestHash?: string;
  readonly roles: readonly string[];
  readonly widgets: readonly {
    readonly id: string;
    readonly title: string;
    readonly fields: readonly { readonly key: string; readonly label: string; readonly roles?: readonly string[]; readonly otherwise: 'mask' | 'hide'; readonly toModel: boolean }[];
    readonly actions: readonly {
      readonly id: string;
      readonly label: string;
      readonly requires: { readonly permission?: string; readonly flag?: string; readonly roles?: readonly string[] };
      readonly rules: readonly { readonly id: string; readonly decision: 'allow' | 'approval' | 'block' | 'backend'; readonly reason: string; readonly approvers?: readonly string[] }[];
      readonly otherwise: 'allow' | 'approval' | 'block';
    }[];
  }[];
}

export interface AdminReads {
  me(token: string): Promise<GovernanceResult<AdminIdentity>>;
  audit(token: string, q?: { readonly tenant?: string; readonly before?: number; readonly limit?: number }): Promise<GovernanceResult<AuditPage>>;
  /** The payload behind one entry of a tenant's log. */
  snapshot(token: string, q: { readonly tenant?: string; readonly seq: number }): Promise<GovernanceResult<{ readonly entry: AuditEntry; readonly payload: unknown; readonly purged: boolean }>>;
  /** What the pilot has shown so far for a tenant: totals, the rules that blocked most, Cordon's own latency. */
  overview(token: string, q?: { readonly tenant?: string }): Promise<GovernanceResult<PilotOverview>>;
  /** Whether each part of the stack Cordon depends on answers right now. */
  health(token: string): Promise<GovernanceResult<{ readonly components: readonly ComponentHealth[]; readonly checkedAt: string }>>;
  /** The rules in force, by role. */
  policy(token: string): Promise<GovernanceResult<PolicyView>>;
  /**
   * A tenant's whole log for its own records or SIEM: every entry, then the chain head signed by Cordon,
   * so the copy can be checked later against the live chain. Exporting is itself logged.
   */
  exportAudit(token: string, q: { readonly tenant?: string; readonly format: 'ndjson' | 'csv' }): Promise<GovernanceResult<AuditExport>>;
}

export interface AuditExport {
  readonly filename: string;
  readonly contentType: string;
  readonly body: string;
  /** The chain head at export time, signed by Cordon's key (a JWT the JWKS verifies). */
  readonly head: { readonly tenant: string; readonly count: number; readonly hash: string; readonly verified: boolean; readonly signature?: string };
}

const CSV_COLUMNS = ['seq', 'at', 'user', 'agent', 'roles', 'kind', 'widget', 'action', 'recordId', 'outcome', 'rule', 'reason', 'surface', 'requestId', 'prevHash', 'hash'] as const;
/** One CSV cell: quoted when needed, and never read as a formula by a spreadsheet. */
const cell = (v: unknown): string => {
  let s = v === undefined || v === null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export interface AdminReadsDeps {
  readonly auth: AuthAdapter;
  readonly store: Store;
  /** Tenants an all-tenants admin can pick from. */
  readonly tenants?: () => readonly string[] | Promise<readonly string[]>;
  readonly clock?: () => number;
  readonly checks?: readonly HealthCheck[];
  readonly latency?: LatencyBook;
  readonly manifest?: () => Manifest;
  readonly manifestHash?: () => string | undefined;
  /** Cordon's key, to sign the chain head of an export. Without it, exports carry no signature. */
  readonly keys?: SigningKeys;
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

  /** Which tenant's counts this admin may read: what the log scope allows, or any tenant with cordon:usage.read.all. */
  const usageScope = async (token: string, wanted: string | undefined): Promise<GovernanceResult<{ p: Principal; tenant: string }>> => {
    const p = await principal(token);
    if (p === undefined) return { ok: false, status: 401, reason: 'Sign in again.' };
    const tenant = wanted ?? p.tenantId;
    if (TENANT.test(tenant) && (await allows(p, PERMISSION_USAGE_READ_ALL))) return { ok: true, value: { p, tenant } };
    return scope(token, wanted);
  };

  /** Any of the admin permissions: enough to see the stack's health and the rules in force. */
  const anyAdmin = async (token: string): Promise<GovernanceResult<Principal>> => {
    const p = await principal(token);
    if (p === undefined) return { ok: false, status: 401, reason: 'Sign in again.' };
    const rights = await Promise.all([PERMISSION_PROPOSE, PERMISSION_APPROVE, PERMISSION_AUDIT_READ, PERMISSION_AUDIT_READ_ALL, PERMISSION_USAGE_READ_ALL].map((perm) => allows(p, perm)));
    return rights.some(Boolean) ? { ok: true, value: p } : { ok: false, status: 403, reason: 'This account has no Cordon admin permissions.' };
  };

  return {
    async overview(token, q = {}) {
      const s = await usageScope(token, q.tenant);
      if (!s.ok) return s;
      const all = await d.store.listAudit(s.value.tenant);
      const people = new Set<string>();
      const surfaces: Record<string, number> = {};
      const blocks = new Map<string, number>();
      let screens = 0;
      let actionsRun = 0;
      let blocked = 0;
      let approvalsRequested = 0;
      for (const e of all) {
        if (e.kind === 'render' || e.kind === 'action') people.add(e.actor.userId);
        if (e.kind === 'render' && e.outcome === 'rendered') {
          screens += 1;
          surfaces[e.surface] = (surfaces[e.surface] ?? 0) + 1;
        }
        if (e.kind === 'action' && e.outcome === 'executed') actionsRun += 1;
        if (e.outcome === 'pending_approval') approvalsRequested += 1;
        if (e.outcome === 'blocked' || e.outcome === 'refused') {
          blocked += 1;
          blocks.set(e.rule, (blocks.get(e.rule) ?? 0) + 1);
        }
      }
      const latency = d.latency?.summary();
      const first = all[0];
      const last = all.at(-1);
      return {
        ok: true,
        value: {
          tenant: s.value.tenant,
          ...(first === undefined ? {} : { from: first.at }),
          ...(last === undefined ? {} : { to: last.at }),
          totals: { screens, actionsRun, blocked, approvalsRequested, people: people.size },
          topBlocks: [...blocks].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([rule, count]) => ({ rule, count })),
          surfaces,
          ...(latency === undefined ? {} : { latency }),
          verify: verifyChain(all, s.value.tenant),
        },
      };
    },

    async health(token) {
      const a = await anyAdmin(token);
      if (!a.ok) return a;
      const components = await Promise.all((d.checks ?? []).map(async (c): Promise<ComponentHealth> => {
        try {
          const r = await Promise.race([c.check(), new Promise<{ status: 'down'; detail: string }>((res) => setTimeout(() => res({ status: 'down', detail: 'No answer within 3 seconds.' }), 3000).unref?.())]);
          return { id: c.id, name: c.name, kind: c.kind, ...r };
        } catch (e) {
          return { id: c.id, name: c.name, kind: c.kind, status: 'down', detail: e instanceof Error ? e.message.slice(0, 200) : 'The check failed.' };
        }
      }));
      return { ok: true, value: { components, checkedAt: new Date(now()).toISOString() } };
    },

    async policy(token) {
      const a = await anyAdmin(token);
      if (!a.ok) return a;
      const m = d.manifest?.();
      if (m === undefined) return { ok: false, status: 404, reason: 'No manifest is loaded.' };
      const roles = new Set<string>();
      const widgets = Object.entries(m.widgets).map(([id, w]) => {
        for (const r of w.requires.roles ?? []) roles.add(r);
        const fields = Object.entries(w.fields).map(([key, f]) => {
          for (const r of f.show?.roles ?? []) roles.add(r);
          return { key, label: f.label, ...(f.show === undefined ? {} : { roles: f.show.roles }), otherwise: f.otherwise, toModel: f.toModel };
        });
        const actions = Object.entries(w.actions).map(([aid, act]) => {
          for (const r of [...(act.requires.roles ?? []), ...(act.approvers ?? [])]) roles.add(r);
          const rules = act.rules.map((r) => {
            for (const x of r.approvers ?? []) roles.add(x);
            const approvers = r.approvers ?? act.approvers;
            return isDelegate(r)
              ? { id: r.id, decision: 'backend' as const, reason: `The backend's ${r.delegate.op} decides.`, ...(r.approvers === undefined ? {} : { approvers: r.approvers }) }
              : { id: r.id, decision: r.decision, reason: r.reason, ...(approvers === undefined ? {} : { approvers }) };
          });
          // What an AI agent acting for the person is held to, shown as one more rule.
          if (act.agents === 'never') rules.unshift({ id: 'agents', decision: 'block', reason: 'Never through an AI assistant.' });
          if (act.agents === 'approval') rules.unshift({ id: 'agents', decision: 'approval', reason: 'Through an AI assistant, a person approves it first.', ...(act.approvers === undefined ? {} : { approvers: act.approvers }) });
          return {
            id: aid, label: act.label, rules, otherwise: act.default,
            requires: { ...(act.requires.permission === undefined ? {} : { permission: act.requires.permission }), ...(act.requires.flag === undefined ? {} : { flag: act.requires.flag }), ...(act.requires.roles === undefined ? {} : { roles: act.requires.roles }) },
          };
        });
        return { id, title: w.title, fields, actions };
      });
      const hash = d.manifestHash?.();
      return { ok: true, value: { ...(hash === undefined ? {} : { manifestHash: hash }), roles: [...roles].sort(), widgets } };
    },

    async me(token) {
      const p = await principal(token);
      if (p === undefined) return { ok: false, status: 401, reason: 'Sign in again.' };
      const [propose, approve, readAudit, readAllTenants, usageAll] = await Promise.all([PERMISSION_PROPOSE, PERMISSION_APPROVE, PERMISSION_AUDIT_READ, PERMISSION_AUDIT_READ_ALL, PERMISSION_USAGE_READ_ALL].map((perm) => allows(p, perm)));
      if (!(propose === true || approve === true || readAudit === true || readAllTenants === true || usageAll === true)) return { ok: false, status: 403, reason: 'This account has no Cordon admin permissions.' };
      const every = async () => [...new Set([...((await d.tenants?.()) ?? []), p.tenantId])];
      const known = readAllTenants === true ? [...new Set([...(await every()), GOVERNANCE_CHAIN])] : usageAll === true ? await every() : readAudit === true ? [p.tenantId] : [];
      const canRead = readAudit === true || readAllTenants === true;
      return {
        ok: true,
        value: {
          userId: p.userId, tenantId: p.tenantId, roles: [...p.roles], tenants: known,
          can: { propose: propose === true, approve: approve === true, readAudit: canRead, readAllTenants: readAllTenants === true, readUsage: canRead || usageAll === true },
        },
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

    async exportAudit(token, q) {
      const s = await scope(token, q.tenant);
      if (!s.ok) return s;
      const { p, tenant } = s.value;
      const all = await d.store.listAudit(tenant);
      const v = verifyChain(all, tenant);
      const exportedAt = new Date(now()).toISOString();
      const headHash = all.at(-1)?.hash ?? '';
      const head = { tenant, count: all.length, hash: headHash, verified: v.ok };
      const signature = d.keys === undefined ? undefined : await new SignJWT({ tenant, count: all.length, head: headHash, verified: v.ok, exportedAt })
        .setProtectedHeader({ alg: SIGNING_ALG, kid: d.keys.kid, typ: 'cordon-audit-head+jwt' }).setIssuedAt(Math.floor(now() / 1000)).setSubject(tenant).sign(d.keys.privateKey);
      const stamp = exportedAt.slice(0, 19).replace(/[:T]/g, '-');
      let body: string;
      if (q.format === 'csv') {
        const rows = all.map((e) => [e.seq, e.at, e.actor.userId, e.actor.agent, e.actor.roles.join(' '), e.kind, e.widget, e.action, e.recordId, e.outcome, e.rule, e.reason, e.surface, (e.context as { requestId?: unknown }).requestId, e.prevHash, e.hash].map(cell).join(','));
        body = [CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
      } else {
        body = [...all.map((e) => JSON.stringify({ type: 'entry', ...e })), JSON.stringify({ type: 'chain-head', ...head, exportedAt, ...(signature === undefined ? {} : { signature }) })].join('\n') + '\n';
      }
      await d.store.appendAudit({
        tenantId: tenant, at: exportedAt, actor: { userId: p.userId, roles: [...p.roles] }, kind: 'audit.export',
        widget: '*', outcome: 'viewed', rule: 'admin:audit-export', surface: 'admin', context: { format: q.format, count: all.length, head: headHash, viewerTenant: p.tenantId },
      });
      return {
        ok: true,
        value: { filename: `cordon-activity-${tenant}-${stamp}.${q.format === 'csv' ? 'csv' : 'ndjson'}`, contentType: q.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8', body, head: { ...head, ...(signature === undefined ? {} : { signature }) } },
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
