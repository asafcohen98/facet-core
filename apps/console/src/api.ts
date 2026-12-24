// The console talks to the proxy exactly as an agent would (/v1/*, with the person's own token), plus the
// local-only /demo/* routes that stand in for the company's IdP, policy engine and flag service.
import type { ActionOutcome, UiPayload } from '@facet/contract';

/** The proxy's address: from the runtime config the console image serves (cordon-config.json), else the build. */
export let PROXY: string = import.meta.env.VITE_FACET_PROXY_URL ?? 'http://127.0.0.1:4000';
export function setProxyUrl(url: string): void {
  PROXY = url;
}
export const MCP_HOST = import.meta.env.VITE_FACET_MCP_HOST_URL ?? 'http://127.0.0.1:5177';
export const DESK = import.meta.env.VITE_FACET_DESK_URL ?? 'http://127.0.0.1:5179';

export interface DemoState {
  tenants: { id: string; name: string; flags: Record<string, boolean> }[];
  users: { id: string; name: string; tenantId: string; roles: string[] }[];
  roles: string[];
}

export interface AuditEntry {
  seq: number;
  at: string;
  kind: string;
  widget: string;
  action?: string;
  outcome: string;
  rule: string;
  reason?: string;
  surface: string;
  actor: { userId: string; roles: string[] };
  context: Record<string, unknown>;
  snapshot?: string;
  hash: string;
  prevHash: string;
}

export type Verify = { ok: true; count: number; head: string } | { ok: false; count: number; brokenAt: number; reason: string };

export interface Approval {
  id: string;
  label: string;
  recordId: string;
  input: Record<string, unknown>;
  requestedBy: { userId: string };
  status: string;
  reason: string;
  canDecide: boolean;
}

export type Proposed = { ok: true; id: string } | { ok: false; problems: string[] };

export interface Proposal {
  id: string;
  hash: string;
  base: string;
  note: string;
  changes: { path: string; change: string; from?: unknown; to?: unknown }[];
  proposedBy: string;
  proposedAt: string;
  status: 'pending' | 'applied' | 'rejected';
  decidedBy?: string;
  reason?: string;
}
export interface Version { hash: string; at: string; by: string; via: 'initial' | 'approved' | 'rollback'; proposalId?: string }
export interface Governance { current: string; proposals: Proposal[]; versions: Version[] }
export type Decided = { ok: true } | { ok: false; error: string };

export interface AdminMe {
  userId: string;
  tenantId: string;
  roles: string[];
  can: { propose: boolean; approve: boolean; readAudit: boolean; readAllTenants: boolean; readUsage: boolean };
  tenants: string[];
}
export interface AuditPage { tenant: string; entries: AuditEntry[]; total: number; nextBefore?: number; verify: Verify }
export interface PilotOverview {
  tenant: string;
  from?: string;
  to?: string;
  totals: { screens: number; actionsRun: number; blocked: number; approvalsRequested: number; people: number };
  topBlocks: { rule: string; count: number }[];
  surfaces: Record<string, number>;
  latency?: { count: number; p50: number; p95: number };
  verify: Verify;
}
export interface Health { components: { id: string; name: string; kind: string; status: 'ok' | 'warn' | 'down'; detail: string }[]; checkedAt: string }
export interface PolicyView {
  manifestHash?: string;
  roles: string[];
  widgets: {
    id: string;
    title: string;
    fields: { key: string; label: string; roles?: string[]; otherwise: 'mask' | 'hide'; toModel: boolean }[];
    actions: { id: string; label: string; requires: { permission?: string; flag?: string; roles?: string[] }; rules: { id: string; decision: 'allow' | 'approval' | 'block' | 'backend'; reason: string; approvers?: string[] }[]; otherwise: 'allow' | 'approval' | 'block' }[];
  }[];
}
export interface OpenedSnapshot { entry: AuditEntry; payload: unknown; purged: boolean }
export type Got<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

const got = async <T>(res: Response): Promise<Got<T>> => {
  if (res.ok) return { ok: true, value: (await res.json()) as T };
  const b = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
  return { ok: false, status: res.status, error: b.error ?? b.reason ?? `The proxy answered ${String(res.status)}.` };
};
const getAs = (path: string, token: string) => fetch(new URL(path, PROXY), { headers: { authorization: `Bearer ${token}`, 'x-facet-surface': 'admin' } });

/** The admin console's reads, with the admin's own token from the company's IdP (or a demo token). */
/** What the extract command's check found for one lifted widget (its report.json), as Cordon keeps it. */
export interface WidgetCheckReport {
  widget: string;
  bytes: number;
  router: string;
  rendered: { text: number; errors: string[] };
  calls: { call: string; operationId?: string; usedBy: string[]; answer: 'sample' | 'no-sample' | 'unmapped'; status: number }[];
  buttons: { label: string; calls: string[]; errors: string[]; blocked: string[] }[];
  blocked: string[];
  escaped: string[];
  hostUse: string[];
  findings: { level: 'fail' | 'warn' | 'ok'; area: 'render' | 'data' | 'button' | 'network' | 'host' | 'fit'; message: string }[];
  passed: boolean;
}
export interface WidgetCheckSummary {
  widget: string;
  latest: { hash: string; at: string; by: string; source: string; report: WidgetCheckReport };
  history: { hash: string; at: string; by: string; source: string; passed: boolean; counts: Record<'fail' | 'warn' | 'ok', number> }[];
}

/** The vendor's setup as one picture (GET /v1/admin/stack): addresses and names, no secrets. */
export type Framework = 'react' | 'vue' | 'svelte' | 'angular';
export type AgentHost = 'claude' | 'chatgpt' | 'copilot' | 'cursor';
export interface StackView {
  product: string;
  source: { kind: 'file'; path: string } | { kind: 'environment' };
  parts: { id: 'frontend' | 'api' | 'signIn' | 'policy' | 'flags' | 'store' | 'agents' | 'audit'; name: string; kind: string; facts: Record<string, string> }[];
  frontend: { name: string; framework: Framework; app: string; main?: string }[];
  agents: { mcpUrl?: string; hosts: AgentHost[] };
  api: { url: string; openapi?: string; manifest?: string };
  publicUrl?: string;
  collectors: string[];
  tenants: string[];
}
export interface ApiRecord { id: string; title: string; kind: string; reads: string; actions: string[]; inUseAs?: string }
export interface DraftedWidget { text: string; widgetId: string; review: { path: string; message: string }[]; check: { path: string; message: string }[] }

export const adminApi = {
  stack: async (token: string) => got<StackView>(await getAs('/v1/admin/stack', token)),
  apiRecords: async (token: string) => got<{ records: ApiRecord[] }>(await getAs('/v1/admin/api/records', token)),
  draftWidget: async (token: string, record: string) => got<DraftedWidget>(await fetch(new URL('/v1/admin/api/draft-widget', PROXY), {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-facet-surface': 'admin' }, body: JSON.stringify({ record }),
  })),
  stackFile: async (token: string) => {
    const res = await getAs('/v1/admin/stack/file', token);
    return res.ok ? { ok: true as const, text: await res.text() } : { ok: false as const, error: `The proxy answered ${String(res.status)}.` };
  },
  me: async (token: string) => got<AdminMe>(await getAs('/v1/admin/me', token)),
  audit: async (token: string, tenant: string, before?: number) =>
    got<AuditPage>(await getAs(`/v1/admin/audit?tenant=${encodeURIComponent(tenant)}&limit=50${before === undefined ? '' : `&before=${String(before)}`}`, token)),
  snapshot: async (token: string, tenant: string, seq: number) => got<OpenedSnapshot>(await getAs(`/v1/admin/audit/${String(seq)}/snapshot?tenant=${encodeURIComponent(tenant)}`, token)),
  overview: async (token: string, tenant: string) => got<PilotOverview>(await getAs(`/v1/admin/overview?tenant=${encodeURIComponent(tenant)}`, token)),
  health: async (token: string) => got<Health>(await getAs('/v1/admin/health', token)),
  policy: async (token: string) => got<PolicyView>(await getAs('/v1/admin/policy', token)),
  widgetChecks: async (token: string) => got<{ widgets: WidgetCheckSummary[] }>(await getAs('/v1/admin/widget-checks', token)),
  /** The tenant's whole log as a file (NDJSON with the signed chain head last, or CSV), and the head it was checked against. */
  exportAudit: async (token: string, tenant: string, format: 'ndjson' | 'csv') => {
    const res = await getAs(`/v1/admin/audit/export?tenant=${encodeURIComponent(tenant)}&format=${format}`, token);
    if (!res.ok) return { ok: false as const, error: `The export failed (${String(res.status)}).` };
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `cordon-activity-${tenant}.${format}`;
    return { ok: true as const, blob: await res.blob(), name, head: res.headers.get('x-cordon-chain-head') ?? '', count: Number(res.headers.get('x-cordon-chain-count') ?? 0) };
  },
  manifestText: async (token: string, hash: string) => {
    const res = await getAs(`/v1/admin/manifest/versions/${hash}`, token);
    return res.ok ? res.text() : undefined;
  },
};

export type ActResponse = ActionOutcome & { timing?: { totalMs: number; backendMs: number } };

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;
const post = (path: string, body: unknown, token?: string) =>
  fetch(new URL(path, PROXY), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-facet-surface': 'console', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });

export const api = {
  state: async () => json<DemoState>(await fetch(new URL('/demo/state', PROXY))),
  token: async (userId: string) => (await json<{ token: string }>(await post('/demo/token', { userId }))).token,
  setRoles: async (userId: string, roles: string[]) => json<DemoState>(await post('/demo/roles', { userId, roles })),
  setFlag: async (tenant: string, flag: string, value: boolean) => json<DemoState>(await post('/demo/flags', { tenant, flag, value })),
  effectiveFlags: async (tenant: string) => json<Record<string, boolean>>(await fetch(new URL(`/demo/flags/effective?tenant=${encodeURIComponent(tenant)}`, PROXY))),
  reset: async () => json<DemoState>(await post('/demo/reset', {})),
  manifest: async () => (await fetch(new URL('/demo/manifest', PROXY))).text(),
  openapi: async () => {
    const res = await fetch(new URL('/demo/openapi', PROXY));
    return res.ok ? res.text() : undefined;
  },
  /** Manifest governance, with an operator's own token: propose, approve or reject, roll back. */
  governance: async (token: string) => json<Governance>(await fetch(new URL('/v1/admin/manifest', PROXY), { headers: { authorization: `Bearer ${token}` } })),
  propose: async (token: string, text: string, note: string): Promise<Proposed> => {
    const res = await post('/v1/admin/manifest/proposals', { text, note }, token);
    const b = await res.json() as { id?: string; error?: string; problems?: string[] };
    return res.ok && b.id !== undefined ? { ok: true, id: b.id } : { ok: false, problems: b.problems ?? [b.error ?? 'The proxy refused it.'] };
  },
  decideProposal: async (token: string, id: string, verdict: 'approve' | 'reject'): Promise<Decided> => {
    const res = await post(`/v1/admin/manifest/proposals/${id}/${verdict}`, {}, token);
    return res.ok ? { ok: true } : { ok: false, error: ((await res.json()) as { error?: string }).error ?? 'Refused.' };
  },
  rollback: async (token: string, hash: string): Promise<Decided> => {
    const res = await post('/v1/admin/manifest/rollback', { hash }, token);
    return res.ok ? { ok: true } : { ok: false, error: ((await res.json()) as { error?: string }).error ?? 'Refused.' };
  },
  audit: async (tenant: string) => json<{ entries: AuditEntry[]; verify: Verify }>(await fetch(new URL(`/demo/audit?tenant=${encodeURIComponent(tenant)}`, PROXY))),
  snapshot: async (hash: string) => json<unknown>(await fetch(new URL(`/demo/snapshot/${hash}`, PROXY))),
  tamper: async (tenant: string, seq: number) => json<{ tampered: boolean; verify: Verify }>(await post('/demo/tamper', { tenant, seq })),
  render: async (token: string, widget: string, params: Record<string, string>) =>
    json<{ payload: UiPayload; timing: { totalMs: number; backendMs: number } }>(await post('/v1/render', { widget, params }, token)),
  act: async (token: string, capability: string, input: Record<string, unknown>) => json<ActResponse>(await post('/v1/actions', { capability, input }, token)),
  /** Sends any body to the Action Gate, as a hostile agent might. */
  raw: async (token: string, path: string, body: unknown) => {
    const res = await post(path, body, token);
    const b = await res.json().catch(() => ({})) as Record<string, unknown>;
    return { status: res.status, body: b };
  },
  approvals: async (token: string) => json<{ approvals: Approval[] }>(await fetch(new URL('/v1/approvals', PROXY), { headers: { authorization: `Bearer ${token}` } })),
  decide: async (token: string, id: string, verdict: 'approve' | 'reject') => json<ActResponse>(await post(`/v1/approvals/${id}/${verdict}`, {}, token)),
};

export function subscribeAudit(onEntry: (tenantId: string) => void): () => void {
  const es = new EventSource(new URL('/demo/audit/stream', PROXY));
  es.onmessage = (e) => {
    try {
      onEntry((JSON.parse(String(e.data)) as { tenantId: string }).tenantId);
    } catch {
      /* ignore malformed events */
    }
  };
  return () => es.close();
}

/**
 * The proxy's change feed for this person (flags, policy or manifest changed), read with fetch so the
 * token travels in a header. Calls onChange for every change after the first message.
 */
export function subscribeChanges(token: string, onChange: (reason: string) => void): () => void {
  const ctrl = new AbortController();
  void (async () => {
    try {
      const res = await fetch(new URL('/v1/changes/stream', PROXY), { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal });
      if (!res.ok || res.body === null) return;
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      let first = true;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += value;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (data === undefined) continue;
          if (first) {
            first = false;
            continue;
          }
          try {
            onChange(String((JSON.parse(data.slice(6)) as { reason?: unknown }).reason ?? 'change'));
          } catch {
            /* ignore malformed events */
          }
        }
      }
    } catch {
      /* aborted or the proxy went away */
    }
  })();
  return () => ctrl.abort();
}
