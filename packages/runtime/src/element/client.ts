// The element's only way out: a short-lived element session and the Facet gateway. Upstream credentials
// never exist here (principle 2); every read and every action goes through the gateway, which applies
// policy before anything renders (principle 2a).
import type { Action, Field, Resource } from '@facet/spec-parser';
import type { ComponentMapping } from '../bind';
import type { Explanation } from '../draft';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** An element session as the customer's backend hands it out (it exchanged its key server-side). */
export interface SessionInfo {
  readonly token: string;
  readonly expiresAt: string;
  /** Base URL of the Facet gateway. */
  readonly gateway: string;
}
export type SessionSource = () => Promise<SessionInfo>;

/** Renews a minute before expiry. */
const REFRESH_MARGIN_MS = 60_000;

export class ElementError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Parses and checks a session answer; anything else fails closed. */
export function asSession(v: unknown): SessionInfo {
  const s = (typeof v === 'object' && v !== null ? v : {}) as Partial<SessionInfo>;
  if (typeof s.token !== 'string' || typeof s.expiresAt !== 'string' || typeof s.gateway !== 'string') {
    throw new ElementError(502, 'no_session', 'The session source answered without a session.');
  }
  return { token: s.token, expiresAt: s.expiresAt, gateway: s.gateway };
}

/** Keeps a session until a minute before it expires; concurrent callers share one request. */
export function cachedSession(obtain: () => Promise<SessionInfo>, clock: () => number = Date.now): SessionSource {
  let current: SessionInfo | undefined;
  let pending: Promise<SessionInfo> | undefined;
  return async () => {
    if (current !== undefined && Date.parse(current.expiresAt) - clock() > REFRESH_MARGIN_MS) return current;
    pending ??= (async () => {
      try {
        current = await obtain();
        return current;
      } finally {
        pending = undefined;
      }
    })();
    return pending;
  };
}

/**
 * Sessions from the customer's own backend endpoint (same origin as the page). The endpoint decides who
 * the user is and which elements they get; `body` lets a page say which of its signed-in users it means.
 */
export function sessionFromEndpoint(url: string, body: Record<string, unknown> = {}, fetchFn: FetchFn = (...a) => fetch(...a), clock: () => number = Date.now): SessionSource {
  return cachedSession(async () => {
    const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new ElementError(res.status, 'no_session', 'Could not start an element session.');
    return asSession(await res.json());
  }, clock);
}

export type FieldTreatment = 'clear' | 'masked';

/** The gateway's render decision for this viewer (GET /v1/elements/:element). */
export type ElementDecision =
  | { readonly element: string; readonly decision: 'deny'; readonly rule: string; readonly reason: string }
  | {
      readonly element: string;
      readonly decision: 'allow' | 'mask';
      readonly rule: string;
      readonly fields: Readonly<Record<string, FieldTreatment>>;
      readonly maxRows?: number;
      readonly export: { readonly allowed: boolean };
      readonly copy: { readonly allowed: boolean };
      readonly explain?: Explanation;
      readonly upstream?: string;
      readonly resource?: Resource;
    };

/** The mapping published for an element version (GET /v1/elements/:element/mapping). */
export interface PublishedMapping {
  readonly element: string;
  readonly version: string;
  readonly current: boolean;
  readonly library: { readonly name: string; readonly version: string };
  readonly mappings: readonly ComponentMapping[];
}

export type ActionOutcome =
  | { readonly decision: 'allow'; readonly ok: boolean; readonly status: number }
  | { readonly decision: 'approval'; readonly reason: string; readonly approvalId: string }
  | { readonly decision: 'block'; readonly reason: string };

export interface ApprovalSummary {
  readonly id: string;
  readonly status: string;
  readonly label: string;
  readonly operationId: string;
  readonly pathParams: Readonly<Record<string, string>>;
  readonly requestedBy: { readonly userId: string; readonly role: string };
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly canDecide: boolean;
  readonly [k: string]: unknown;
}

const PIN_HEADER = 'facet-element-version';

export interface ElementClientOptions {
  readonly session: SessionSource;
  readonly fetch?: FetchFn;
  /** Element version the embed was built for; omit to follow the current version. */
  readonly pin?: string;
}

export class ElementClient {
  readonly #session: SessionSource;
  readonly #fetch: FetchFn;
  readonly pin: string | undefined;

  constructor(opts: ElementClientOptions) {
    this.#session = opts.session;
    this.#fetch = opts.fetch ?? ((...a) => fetch(...a));
    this.pin = opts.pin;
  }

  async #call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const s = await this.#session();
    const res = await this.#fetch(`${s.gateway}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${s.token}`,
        accept: 'application/json',
        ...(this.pin === undefined ? {} : { [PIN_HEADER]: this.pin }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const e = (json ?? {}) as { error?: unknown; message?: unknown };
      throw new ElementError(res.status, typeof e.error === 'string' ? e.error : 'error', typeof e.message === 'string' ? e.message : `The gateway answered ${String(res.status)}.`);
    }
    return { status: res.status, json: json as T };
  }

  async decision(element: string): Promise<ElementDecision> {
    return (await this.#call<ElementDecision>('GET', `/v1/elements/${encodeURIComponent(element)}`)).json;
  }

  /** The published mapping, or undefined when the element has none (it then renders neutral). */
  async mapping(element: string): Promise<PublishedMapping | undefined> {
    try {
      return (await this.#call<PublishedMapping>('GET', `/v1/elements/${encodeURIComponent(element)}/mapping`)).json;
    } catch (e) {
      if (e instanceof ElementError && e.status === 404 && e.code === 'not_found') return undefined;
      throw e;
    }
  }

  /** One page of the resource's list, as the gateway shaped it for this viewer. */
  async list(upstream: string, resource: Resource, limit = 100, filters: Readonly<Record<string, string>> = {}): Promise<unknown> {
    const op = resource.list;
    if (op === undefined) throw new ElementError(400, 'not_listable', `${resource.label} cannot be listed.`);
    if (/\{[^}]+\}/.test(op.path)) throw new ElementError(400, 'scoped', `${resource.label} needs a scope this element does not have.`);
    const p = op.pagination;
    const limitParam = p.style === 'cursor' || p.style === 'offset' ? p.limitParam : p.style === 'page' ? p.sizeParam : undefined;
    const q = new URLSearchParams();
    for (const [name, value] of Object.entries(filters)) {
      if (op.params.some((x) => x.in === 'query' && x.name === name) && !paginationParams(op).has(name)) q.set(name, value);
    }
    if (limitParam !== undefined) q.set(limitParam, String(limit));
    const qs = q.toString();
    return (await this.#call<unknown>('GET', `/v1/upstreams/${encodeURIComponent(upstream)}${op.path}${qs === '' ? '' : `?${qs}`}`)).json;
  }

  async act(upstream: string, action: Action, params: Readonly<Record<string, string>>, body?: Readonly<Record<string, unknown>>): Promise<ActionOutcome> {
    try {
      const { status, json } = await this.#call<{ decision: string; reason?: string; approval?: { id: string }; result?: { ok: boolean; status: number } }>(
        'POST', '/v1/actions', { upstream, operationId: action.operationId, params, ...(body === undefined ? {} : { body }) },
      );
      if (status === 202 && json.approval) return { decision: 'approval', reason: json.reason ?? '', approvalId: json.approval.id };
      return { decision: 'allow', ok: json.result?.ok ?? true, status: json.result?.status ?? status };
    } catch (e) {
      if (e instanceof ElementError && e.status === 403 && e.code === 'blocked') return { decision: 'block', reason: e.message };
      throw e;
    }
  }

  async approvals(): Promise<ApprovalSummary[]> {
    return (await this.#call<{ approvals: ApprovalSummary[] }>('GET', '/v1/approvals')).json.approvals;
  }

  async decide(id: string, verdict: 'approve' | 'reject'): Promise<void> {
    await this.#call('POST', `/v1/approvals/${encodeURIComponent(id)}/${verdict}`, {});
  }
}

/** Query parameters that page through a list: the element sets them, never a caller. */
function paginationParams(op: NonNullable<Resource['list']>): Set<string> {
  const p = op.pagination as Partial<Record<'limitParam' | 'cursorParam' | 'offsetParam' | 'pageParam' | 'sizeParam', string>>;
  return new Set([p.limitParam, p.cursorParam, p.offsetParam, p.pageParam, p.sizeParam].filter((x): x is string => x !== undefined));
}

/** The path parameter an item action needs (`/hosts/{id}/isolate` → `id`). */
export function itemParam(action: Action): string | undefined {
  return action.params.find((p) => p.in === 'path')?.name;
}

/** Text fields a person fills in before an action runs (e.g. an optional reason). */
export function textInputs(action: Action): readonly Field[] {
  return action.body.filter((f) => f.type === 'string' && f.enum === undefined && !f.sensitive);
}
