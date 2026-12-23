// What the extract command's check found for each lifted widget, kept where the vendor's staff can see it:
// does it render, which of its API calls Cordon answers, what each button does inside an agent, and
// whether it fits the agent's frame. A check is sent by whoever ships the widget (a person, or CI with a
// service account holding cordon:manifest.propose), stored as a snapshot beside the deployment-wide
// audit chain (GOVERNANCE_CHAIN) and written to that chain, so the history of checks cannot be quietly
// rewritten. The vendor's staff read the latest check per widget and its recent history in the console.
import type { AuthAdapter, Principal } from '@facet/adapters';
import { AuthError } from '@facet/adapters';
import { sha256, type AuditEntry } from './audit';
import type { Json } from './canonical';
import { GOVERNANCE_CHAIN, PERMISSION_APPROVE, PERMISSION_PROPOSE, type GovernanceResult } from './governance';
import { PERMISSION_USAGE_READ_ALL } from './admin';
import type { Store } from './store';

export type CheckLevel = 'fail' | 'warn' | 'ok';

/** The report the extract command writes (report.json), as Cordon keeps it. */
export interface WidgetCheckReport {
  readonly widget: string;
  readonly bytes: number;
  readonly router: string;
  readonly rendered: { readonly text: number; readonly errors: readonly string[] };
  readonly calls: readonly { readonly call: string; readonly operationId?: string; readonly usedBy: readonly string[]; readonly answer: 'sample' | 'no-sample' | 'unmapped'; readonly status: number }[];
  readonly buttons: readonly { readonly label: string; readonly calls: readonly string[]; readonly errors: readonly string[]; readonly blocked: readonly string[] }[];
  readonly blocked: readonly string[];
  readonly escaped: readonly string[];
  readonly hostUse: readonly string[];
  readonly findings: readonly { readonly level: CheckLevel; readonly area: 'render' | 'data' | 'button' | 'network' | 'host' | 'fit'; readonly message: string }[];
  readonly passed: boolean;
}

/** One recorded check: who sent it, when, where from, and the report. */
export interface WidgetCheck {
  readonly hash: string;
  readonly at: string;
  readonly by: string;
  /** Where it ran, in a few words ("CI main@f07abf1", "Lin's laptop"). */
  readonly source: string;
  readonly report: WidgetCheckReport;
}

export interface WidgetCheckSummary {
  readonly widget: string;
  readonly latest: WidgetCheck;
  /** Earlier checks of the same widget, newest first, without their reports. */
  readonly history: readonly { readonly hash: string; readonly at: string; readonly by: string; readonly source: string; readonly passed: boolean; readonly counts: Readonly<Record<CheckLevel, number>> }[];
}

export interface WidgetChecks {
  record(token: string, report: WidgetCheckReport, source: string): Promise<GovernanceResult<WidgetCheck>>;
  /**
   * Records a check read from a file the deployment ships (a report CI keeps in the repository), at
   * start-up, as `cordon@deploy`. Does nothing when the widget's latest check is already this report.
   */
  importFile(report: WidgetCheckReport, source: string): Promise<'recorded' | 'unchanged'>;
  list(token: string): Promise<GovernanceResult<{ readonly widgets: readonly WidgetCheckSummary[] }>>;
}

export interface WidgetChecksDeps {
  readonly auth: AuthAdapter;
  readonly store: Store;
  readonly surface?: string;
  readonly clock?: () => number;
  /** How many earlier checks per widget the list returns. */
  readonly historySize?: number;
}

const SOURCE_MAX = 120;
const KIND = 'widget.check';

export function countFindings(r: Pick<WidgetCheckReport, 'findings'>): Record<CheckLevel, number> {
  const c: Record<CheckLevel, number> = { fail: 0, warn: 0, ok: 0 };
  for (const f of r.findings) c[f.level] += 1;
  return c;
}

/** The recorded checks in the chain, oldest first. Pure. */
export function checkEntries(entries: readonly AuditEntry[]): { hash: string; at: string; by: string; source: string; widget: string; passed: boolean; counts: Record<CheckLevel, number> }[] {
  const out = [];
  for (const e of entries) {
    if (e.kind !== KIND || e.snapshot === undefined) continue;
    const c = e.context as Record<string, unknown>;
    const counts = (c.counts ?? {}) as Partial<Record<CheckLevel, unknown>>;
    const n = (v: unknown) => (typeof v === 'number' ? v : 0);
    out.push({
      hash: e.snapshot, at: e.at, by: e.actor.userId, widget: e.widget,
      source: typeof c.source === 'string' ? c.source : '', passed: e.outcome === 'updated' && c.passed === true,
      counts: { fail: n(counts.fail), warn: n(counts.warn), ok: n(counts.ok) },
    });
  }
  return out;
}

export function createWidgetChecks(d: WidgetChecksDeps): WidgetChecks {
  const now = d.clock ?? Date.now;
  const surface = d.surface ?? 'admin';
  const keep = d.historySize ?? 10;

  const verify = async (token: string): Promise<{ ok: true; p: Principal } | { ok: false; status: 401; reason: string }> => {
    try {
      return { ok: true, p: await d.auth.verify(token) };
    } catch (e) {
      if (e instanceof AuthError) return { ok: false, status: 401, reason: 'Sign in again.' };
      throw e;
    }
  };
  const allows = async (p: Principal, perm: string) => (await d.auth.check(p, perm)).allow;

  const reportOf = async (hash: string): Promise<WidgetCheckReport | undefined> => {
    const snap = (await d.store.getSnapshot(hash)) as { widgetCheck?: WidgetCheckReport } | undefined;
    return snap?.widgetCheck !== undefined && sha256({ widgetCheck: snap.widgetCheck as unknown as Json }) === hash ? snap.widgetCheck : undefined;
  };

  const write = async (actor: { userId: string; roles: string[] }, report: WidgetCheckReport, source: string, how: string) => {
    // The verdict is worked out again from the findings, so a report cannot say it passed with a failure in it.
    const counts = countFindings(report);
    const stored: WidgetCheckReport = { ...report, passed: counts.fail === 0 };
    const hash = sha256({ widgetCheck: stored as unknown as Json });
    await d.store.putSnapshot(hash, { widgetCheck: stored });
    const e = await d.store.appendAudit({
      tenantId: GOVERNANCE_CHAIN, at: new Date(now()).toISOString(), actor,
      kind: KIND, widget: stored.widget, outcome: 'updated', rule: `governance:${KIND}`, surface: how, snapshot: hash,
      context: { source, passed: stored.passed, counts },
    });
    return { hash, at: e.at, by: actor.userId, source, report: stored };
  };

  return {
    async record(token, report, source) {
      const v = await verify(token);
      if (!v.ok) return v;
      if (!(await allows(v.p, PERMISSION_PROPOSE))) return { ok: false, status: 403, reason: `You need ${PERMISSION_PROPOSE} to record a widget check.` };
      if (source.length > SOURCE_MAX) return { ok: false, status: 400, reason: `Keep the source under ${String(SOURCE_MAX)} characters.` };
      return { ok: true, value: await write({ userId: v.p.userId, roles: [...v.p.roles] }, report, source, surface) };
    },

    async importFile(report, source) {
      const counts = countFindings(report);
      const hash = sha256({ widgetCheck: { ...report, passed: counts.fail === 0 } as unknown as Json });
      const last = checkEntries(await d.store.listAudit(GOVERNANCE_CHAIN)).filter((c) => c.widget === report.widget).at(-1);
      if (last?.hash === hash) return 'unchanged';
      // Several instances start at once: only one of them records it.
      if (!(await d.store.consumeCapability(`widget-check-import:${hash}:${last?.hash ?? 'first'}`, Math.floor(now() / 1000) + 365 * 24 * 3600))) return 'unchanged';
      await write({ userId: 'cordon@deploy', roles: [] }, report, source.slice(0, SOURCE_MAX), 'deploy');
      return 'recorded';
    },

    async list(token) {
      const v = await verify(token);
      if (!v.ok) return v;
      const can = await Promise.all([PERMISSION_PROPOSE, PERMISSION_APPROVE, PERMISSION_USAGE_READ_ALL].map((perm) => allows(v.p, perm)));
      if (!can.some(Boolean)) return { ok: false, status: 403, reason: 'Widget checks are for the people who run Cordon.' };
      const byWidget = new Map<string, ReturnType<typeof checkEntries>>();
      for (const c of checkEntries(await d.store.listAudit(GOVERNANCE_CHAIN))) byWidget.set(c.widget, [c, ...(byWidget.get(c.widget) ?? [])]);
      const widgets: WidgetCheckSummary[] = [];
      for (const [widget, checks] of byWidget) {
        const [head, ...rest] = checks;
        if (head === undefined) continue;
        const report = await reportOf(head.hash);
        if (report === undefined) continue;
        widgets.push({
          widget,
          latest: { hash: head.hash, at: head.at, by: head.by, source: head.source, report },
          history: rest.slice(0, keep).map(({ hash, at, by, source, passed, counts }) => ({ hash, at, by, source, passed, counts })),
        });
      }
      widgets.sort((a, b) => Number(a.latest.report.passed) - Number(b.latest.report.passed) || a.widget.localeCompare(b.widget));
      return { ok: true, value: { widgets } };
    },
  };
}
