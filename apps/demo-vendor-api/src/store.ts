/**
 * In-memory store for the Halvard mock. Every query and action takes the caller's
 * org id first; there is no way to read or change data without one.
 */
import type { Alert, Host, OrgData, User, Vulnerability } from './seed';
import type { AlertSeverity, AlertStatus, HostStatus, VulnSeverity } from './schemas';

export interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

export interface PageRequest {
  limit?: number | undefined;
  cursor?: string | undefined;
}

export type HostView = Omit<Host, 'agent_version' | 'tags'>;
export type HostDetailView = Host & { open_alert_count: number };

export type ActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'not_found' | 'conflict'; message: string };

export class BadCursorError extends Error {}

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
}

export function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const o = (parsed as { o?: unknown }).o;
    if (typeof o === 'number' && Number.isInteger(o) && o >= 0) return o;
  } catch {
    // fall through
  }
  throw new BadCursorError('cursor is not valid');
}

export function paginate<T>(items: readonly T[], req: PageRequest): Page<T> {
  const offset = decodeCursor(req.cursor);
  const limit = Math.min(Math.max(req.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const data = items.slice(offset, offset + limit);
  const next = offset + limit < items.length ? encodeCursor(offset + limit) : null;
  return { data, next_cursor: next };
}

const hostView = ({ agent_version: _a, tags: _t, ...rest }: Host): HostView => ({ ...rest });

/** Every read returns a copy: callers can never hold or mutate the store's own records. */
const copy = <T>(x: T): T => structuredClone(x);

export class HalvardStore {
  private readonly orgs = new Map<string, OrgData>();

  constructor(
    data: readonly OrgData[],
    private readonly clock: () => number = Date.now,
  ) {
    for (const d of data) this.orgs.set(d.org.id, structuredClone(d));
  }

  orgIds(): string[] {
    return [...this.orgs.keys()];
  }

  private org(orgId: string): OrgData {
    const o = this.orgs.get(orgId);
    // An unknown org can only come from a bug in auth; fail closed.
    if (!o) throw new Error(`unknown org ${orgId}`);
    return o;
  }

  // ---------- hosts ----------

  listHosts(orgId: string, f: { status?: HostStatus | undefined; min_risk?: number | undefined } & PageRequest): Page<HostView> {
    const items = this.org(orgId)
      .hosts.filter((h) => (f.status ? h.status === f.status : true))
      .filter((h) => (f.min_risk !== undefined ? h.risk_score >= f.min_risk : true))
      .sort((a, b) => a.hostname.localeCompare(b.hostname))
      .map(hostView);
    return paginate(items, f);
  }

  getHost(orgId: string, id: string): HostDetailView | undefined {
    const o = this.org(orgId);
    const h = o.hosts.find((x) => x.id === id);
    if (!h) return undefined;
    const open = o.alerts.filter((a) => a.hostname === h.hostname && a.status === 'open').length;
    return { ...copy(h), open_alert_count: open };
  }

  isolateHost(orgId: string, id: string): ActionResult<HostView> {
    return this.setHostStatus(orgId, id, 'isolated');
  }

  releaseHost(orgId: string, id: string): ActionResult<HostView> {
    return this.setHostStatus(orgId, id, 'online');
  }

  private setHostStatus(orgId: string, id: string, to: HostStatus): ActionResult<HostView> {
    const h = this.org(orgId).hosts.find((x) => x.id === id);
    if (!h) return { ok: false, code: 'not_found', message: 'host not found' };
    if (h.status === to) return { ok: false, code: 'conflict', message: `host is already ${to}` };
    h.status = to;
    return { ok: true, value: hostView(h) };
  }

  // ---------- alerts ----------

  listAlerts(
    orgId: string,
    f: { severity?: AlertSeverity | undefined; status?: AlertStatus | undefined; hostname?: string | undefined } & PageRequest,
  ): Page<Alert> {
    const items = this.org(orgId)
      .alerts.filter((a) => (f.severity ? a.severity === f.severity : true))
      .filter((a) => (f.status ? a.status === f.status : true))
      .filter((a) => (f.hostname ? a.hostname === f.hostname : true))
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
    return paginate(items.map(copy), f);
  }

  getAlert(orgId: string, id: string): Alert | undefined {
    const a = this.org(orgId).alerts.find((x) => x.id === id);
    return a && copy(a);
  }

  resolveAlert(orgId: string, id: string, note: string | undefined): ActionResult<Alert> {
    const a = this.org(orgId).alerts.find((x) => x.id === id);
    if (!a) return { ok: false, code: 'not_found', message: 'alert not found' };
    if (a.status === 'resolved') return { ok: false, code: 'conflict', message: 'alert is already resolved' };
    a.status = 'resolved';
    a.resolved_at = new Date(this.clock()).toISOString();
    a.resolution_note = note ?? null;
    return { ok: true, value: copy(a) };
  }

  // ---------- vulnerabilities ----------

  listVulnerabilities(orgId: string, f: { severity?: VulnSeverity | undefined; host?: string | undefined } & PageRequest): Page<Vulnerability> {
    const items = this.org(orgId)
      .vulnerabilities.filter((v) => (f.severity ? v.severity === f.severity : true))
      .filter((v) => (f.host ? v.host === f.host : true))
      .sort((a, b) => b.cvss - a.cvss || a.id.localeCompare(b.id));
    return paginate(items.map(copy), f);
  }

  getVulnerability(orgId: string, id: string): Vulnerability | undefined {
    const v = this.org(orgId).vulnerabilities.find((x) => x.id === id);
    return v && copy(v);
  }

  // ---------- users ----------

  listUsers(orgId: string, f: PageRequest): Page<User> {
    const items = this.org(orgId).users.map(copy).sort((a, b) => a.username.localeCompare(b.username));
    return paginate(items, f);
  }

  getUser(orgId: string, id: string): User | undefined {
    const u = this.org(orgId).users.find((x) => x.id === id);
    return u && copy(u);
  }

  revokeUserSessions(orgId: string, id: string): ActionResult<{ user_id: string; revoked_sessions: number; revoked_at: string }> {
    const u = this.org(orgId).users.find((x) => x.id === id);
    if (!u) return { ok: false, code: 'not_found', message: 'user not found' };
    const revoked = u.active_sessions;
    u.active_sessions = 0;
    return { ok: true, value: { user_id: u.id, revoked_sessions: revoked, revoked_at: new Date(this.clock()).toISOString() } };
  }
}
