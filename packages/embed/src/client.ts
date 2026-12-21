// The company's own app talks to Cordon the way an agent does: the person's own token, the Render Gate
// for a widget, the Action Gate for a click, and the change feed so an open widget follows a role or
// flag change. Nothing here decides anything; the proxy does.
import type { ActionOutcome, UiPayload } from '@facet/contract';

export interface CordonClientOptions {
  /** The proxy's base URL. */
  readonly url: string;
  /** Returns the signed-in person's current token from the company's IdP. Called on every request. */
  readonly getToken: () => string | Promise<string>;
  /** Shown in the audit log as the surface. Default `embedded`. */
  readonly surface?: string;
  readonly fetch?: typeof fetch;
}

export type RenderOutcome =
  | { readonly ok: true; readonly payload: UiPayload; readonly timing?: { readonly totalMs: number; readonly backendMs: number } }
  | { readonly ok: false; readonly status: number; readonly reason: string };

/** A request waiting for (or decided by) someone with the right role, as Cordon lists it for this person. */
export interface CordonApproval {
  readonly id: string;
  readonly label: string;
  readonly widget: string;
  readonly recordId: string;
  /** How people name the record, e.g. NW-1001. */
  readonly recordName?: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly requestedBy: { readonly userId: string; readonly agent?: string; readonly name?: string; readonly agentName?: string };
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly approvers: readonly string[];
  readonly reason: string;
  readonly status: string;
  readonly decidedBy?: { readonly userId: string };
  readonly decidedAt?: string;
  /** Whether this person may approve or reject it now. */
  readonly canDecide: boolean;
}

export type ApprovalsOutcome = { readonly ok: true; readonly approvals: readonly CordonApproval[] } | { readonly ok: false; readonly status: number; readonly reason: string };

/** One entry of the company's own "what they saw" log, as Cordon lists it for the company's admin. */
export interface CordonActivityEntry {
  readonly seq: number;
  readonly at: string;
  /** `agent` is set when an AI assistant acted for this person. */
  readonly actor: { readonly userId: string; readonly roles: readonly string[]; readonly agent?: string; readonly name?: string; readonly agentName?: string };
  /** render, action, approval.approve, approval.reject, audit.snapshot.view, ... */
  readonly kind: string;
  readonly widget: string;
  readonly action?: string;
  readonly recordId?: string;
  readonly outcome: string;
  readonly rule: string;
  readonly reason?: string;
  readonly surface: string;
  /** Present when the exact screen the person saw was kept. */
  readonly snapshot?: string;
}
export interface CordonActivityPage {
  readonly tenant: string;
  /** Newest first. */
  readonly entries: readonly CordonActivityEntry[];
  readonly total: number;
  /** Pass as `before` for the next, older page. */
  readonly nextBefore?: number;
  readonly verify: { readonly ok: boolean; readonly count: number; readonly brokenAt?: number };
}
export type ActivityOutcome = { readonly ok: true; readonly page: CordonActivityPage } | { readonly ok: false; readonly status: number; readonly reason: string };
/** The screen behind one entry, exactly as the person saw it. Opening it is itself written to the log. */
export type SeenOutcome =
  | { readonly ok: true; readonly entry: CordonActivityEntry; readonly payload: unknown; readonly purged: boolean }
  | { readonly ok: false; readonly status: number; readonly reason: string };

export interface CordonClient {
  render(widget: string, params?: Record<string, string>): Promise<RenderOutcome>;
  act(capability: string, input: Record<string, unknown>): Promise<ActionOutcome>;
  /**
   * Calls onChange when something that decides what this person sees changed (flags, policy, the
   * manifest). Reconnects after a dropped connection. Returns a function that stops watching.
   */
  watch(onChange: (reason: string) => void, opts?: { retryMs?: number }): () => void;
  /** The tenant's approval requests, each marked with whether this person may decide it. */
  approvals?(): Promise<ApprovalsOutcome>;
  /** Approves or rejects a request. Cordon checks the role, and everything else, again first. */
  decide?(approvalId: string, verdict: 'approve' | 'reject'): Promise<ActionOutcome>;
  /** The company's own log, for someone allowed to read it (cordon:audit.read). Others get 403. */
  activity?(opts?: { readonly before?: number; readonly limit?: number }): Promise<ActivityOutcome>;
  /** What a person saw, for one render entry of the company's log. */
  seen?(seq: number): Promise<SeenOutcome>;
}

const SURFACE = /^[a-z][a-z0-9-]{0,19}$/;
const reasonOf = (body: unknown, fallback: string): string => {
  const o = body as { reason?: unknown; error?: unknown } | null;
  const r = typeof o?.reason === 'string' ? o.reason : typeof o?.error === 'string' ? o.error : fallback;
  return r.slice(0, 300);
};

export function createCordonClient(o: CordonClientOptions): CordonClient {
  const surface = o.surface ?? 'embedded';
  if (!SURFACE.test(surface)) throw new Error('surface must be lower-case letters, digits and dashes, up to 20');
  const doFetch = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const headers = async (): Promise<Record<string, string>> => ({ authorization: `Bearer ${await o.getToken()}`, 'x-facet-surface': surface });
  const post = async (path: string, body: unknown) => doFetch(new URL(path, o.url), {
    method: 'POST',
    headers: { ...(await headers()), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  return {
    async render(widget, params = {}) {
      const res = await post('/v1/render', { widget, params });
      const body = (await res.json().catch(() => null)) as { payload?: UiPayload; timing?: { totalMs: number; backendMs: number } } | null;
      if (!res.ok || body?.payload === undefined) return { ok: false, status: res.status, reason: reasonOf(body, 'Cordon could not render this view.') };
      return { ok: true, payload: body.payload, ...(body.timing === undefined ? {} : { timing: body.timing }) };
    },
    async act(capability, input) {
      const res = await post('/v1/actions', { capability, input });
      const body = (await res.json().catch(() => null)) as ActionOutcome | null;
      if (body !== null && typeof body.outcome === 'string') return body;
      return { outcome: 'failed', reason: reasonOf(body, 'Cordon could not complete this action.'), rule: `http:${String(res.status)}` };
    },
    async approvals() {
      const res = await doFetch(new URL('/v1/approvals', o.url), { headers: await headers() });
      const body = (await res.json().catch(() => null)) as { approvals?: CordonApproval[] } | null;
      if (!res.ok || !Array.isArray(body?.approvals)) return { ok: false, status: res.status, reason: reasonOf(body, 'Cordon could not list approvals.') };
      return { ok: true, approvals: body.approvals };
    },
    async decide(approvalId, verdict) {
      const res = await post(`/v1/approvals/${encodeURIComponent(approvalId)}/${verdict}`, {});
      const body = (await res.json().catch(() => null)) as ActionOutcome | null;
      if (body !== null && typeof body.outcome === 'string') return body;
      return { outcome: 'failed', reason: reasonOf(body, 'Cordon could not record the decision.'), rule: `http:${String(res.status)}` };
    },
    async activity(opts = {}) {
      const url = new URL('/v1/admin/audit', o.url);
      if (opts.before !== undefined) url.searchParams.set('before', String(opts.before));
      if (opts.limit !== undefined) url.searchParams.set('limit', String(opts.limit));
      const res = await doFetch(url, { headers: await headers() });
      const body = (await res.json().catch(() => null)) as CordonActivityPage | null;
      if (!res.ok || !Array.isArray(body?.entries)) return { ok: false, status: res.status, reason: reasonOf(body, 'Cordon could not read the activity log.') };
      return { ok: true, page: body };
    },
    async seen(seq) {
      const res = await doFetch(new URL(`/v1/admin/audit/${String(Math.floor(seq))}/snapshot`, o.url), { headers: await headers() });
      const body = (await res.json().catch(() => null)) as { entry?: CordonActivityEntry; payload?: unknown; purged?: boolean } | null;
      if (!res.ok || body?.entry === undefined) return { ok: false, status: res.status, reason: reasonOf(body, 'Cordon could not open that screen.') };
      return { ok: true, entry: body.entry, payload: body.payload ?? null, purged: body.purged === true };
    },
    watch(onChange, opts = {}) {
      const ctrl = new AbortController();
      const retryMs = opts.retryMs ?? 2000;
      const wait = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); ctrl.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
      void (async () => {
        let connectedBefore = false;
        while (!ctrl.signal.aborted) {
          try {
            const res = await doFetch(new URL('/v1/changes/stream', o.url), { headers: await headers(), signal: ctrl.signal });
            if (res.status === 401) {
              // The token expired: getToken() is asked again on the next try.
              await wait(retryMs);
              continue;
            }
            if (!res.ok || res.body === null) throw new Error(`change feed answered HTTP ${String(res.status)}`);
            // Anything may have changed while the feed was down, so a reconnect counts as a change.
            if (connectedBefore) onChange('reconnected');
            connectedBefore = true;
            const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
            let buf = '';
            let first = true;
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += value;
              let i;
              while ((i = buf.indexOf('\n\n')) >= 0) {
                const data = buf.slice(0, i).split('\n').find((l) => l.startsWith('data: '));
                buf = buf.slice(i + 2);
                if (data === undefined) continue;
                if (first) { first = false; continue; }
                let reason = 'change';
                try { const r = (JSON.parse(data.slice(6)) as { reason?: unknown }).reason; if (typeof r === 'string') reason = r.slice(0, 40); } catch { /* keep 'change' */ }
                onChange(reason);
              }
            }
          } catch {
            /* dropped or aborted */
          }
          if (!ctrl.signal.aborted) await wait(retryMs);
        }
      })();
      return () => ctrl.abort();
    },
  };
}
