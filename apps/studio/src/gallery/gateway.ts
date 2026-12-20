// Browser side of an element session: everything goes to the Facet gateway with the scoped session
// token the vendor backend minted. No upstream key, no upstream URL.
import type { Action, Resource } from '@facet/spec-parser';
import { getPath } from '@facet/ui';

export type Persona = 'analyst' | 'soc-lead' | 'partner' | 'standard-lead';
export const PERSONAS: readonly Persona[] = ['analyst', 'soc-lead', 'partner', 'standard-lead'];

export class GatewayError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly rule?: string) {
    super(message);
  }
}

interface Minted {
  readonly token: string;
  readonly expiresAt: string;
  readonly user: { readonly id: string; readonly role: string };
  readonly org?: { readonly name: string; readonly plan: string };
  readonly gateway: string;
}
type FetchFn = typeof fetch;

/** Refresh a minute before expiry, so a request never carries a token that dies in flight. */
const REFRESH_MARGIN_MS = 60_000;

export class GatewaySession {
  #minted: Minted | undefined;
  #pending: Promise<Minted> | undefined;

  /**
   * @param pin element version the embed was built for (sent as `facet-element-version`); the gateway then
   * answers in that version's shape (M4b). Omit to follow the current version.
   */
  constructor(readonly persona: Persona, private readonly fetchFn: FetchFn = (...a) => fetch(...a), private readonly clock: () => number = Date.now, readonly pin?: string) {}

  get user(): Minted['user'] | undefined { return this.#minted?.user; }
  get org(): Minted['org'] { return this.#minted?.org; }

  async #session(): Promise<Minted> {
    const m = this.#minted;
    if (m !== undefined && Date.parse(m.expiresAt) - this.clock() > REFRESH_MARGIN_MS) return m;
    this.#pending ??= (async () => {
      try {
        const res = await this.fetchFn('/api/facet-session', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ as: this.persona }),
        });
        if (!res.ok) throw new GatewayError(res.status, 'no_session', 'Could not start an element session.');
        this.#minted = (await res.json()) as Minted;
        return this.#minted;
      } finally {
        this.#pending = undefined;
      }
    })();
    return this.#pending;
  }

  async #send(method: 'GET' | 'POST', path: string, body: unknown, accept: string): Promise<{ res: Response; text: string }> {
    const s = await this.#session();
    const res = await this.fetchFn(`${s.gateway}${path}`, {
      method,
      headers: { authorization: `Bearer ${s.token}`, accept, ...(this.pin === undefined ? {} : { 'facet-element-version': this.pin }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) {
      let e: { error?: string; message?: string; rule?: string } = {};
      try {
        e = (text === '' ? {} : JSON.parse(text)) as typeof e;
      } catch { /* not JSON: fall back to the status */ }
      throw new GatewayError(res.status, e.error ?? 'error', e.message ?? `${String(res.status)} ${res.statusText}`, e.rule);
    }
    return { res, text };
  }

  async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const { text } = await this.#send(method, path, body, 'application/json');
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  /** A file the gateway produces (an export): its text and the file name the gateway chose. */
  async download(path: string): Promise<{ text: string; filename: string; type: string }> {
    const { res, text } = await this.#send('GET', path, undefined, 'text/csv');
    const m = /filename="([^"]{1,200})"/.exec(res.headers.get('content-disposition') ?? '');
    return { text, filename: m?.[1] ?? 'export.csv', type: res.headers.get('content-type') ?? 'text/csv' };
  }

  get<T>(path: string): Promise<T> { return this.request<T>('GET', path); }
  post<T>(path: string, body?: unknown): Promise<T> { return this.request<T>('POST', path, body ?? {}); }
}

/** Names of the `{params}` in a path template, in order. */
export function pathParamNames(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1] ?? '');
}

/**
 * Path parameters for an item action on `record`: the record's id fills the last parameter that is
 * not a collection scope; scope parameters come from `scope`. Undefined when the id is missing.
 */
export function actionParams(resource: Resource, action: Pick<Action, 'path'>, record: Record<string, unknown> | undefined, scope: Readonly<Record<string, string>> = {}): Record<string, string> | undefined {
  const names = pathParamNames(action.path);
  const params: Record<string, string> = {};
  const idName = [...names].reverse().find((n) => !resource.scopeParams.includes(n));
  for (const n of names) {
    if (n === idName) {
      const v = record === undefined || resource.idField === undefined ? undefined : getPath(record, resource.idField);
      if (typeof v !== 'string' && typeof v !== 'number') return undefined;
      params[n] = String(v);
    } else {
      const v = scope[n];
      if (v === undefined) return undefined;
      params[n] = v;
    }
  }
  return params;
}

export interface ActionDecision {
  readonly upstream: string;
  readonly operationId: string;
  readonly element: string;
  readonly decision: 'allow' | 'approval' | 'block';
  readonly reason: string;
  readonly rule: string;
}

/**
 * The resource with each action's state and reason replaced by the gateway's decision for this
 * session. An action the gateway did not return (its element is not granted) is blocked.
 */
export function governed(resource: Resource, decisions: readonly ActionDecision[]): Resource {
  const by = new Map(decisions.map((d) => [d.operationId, d]));
  return {
    ...resource,
    actions: resource.actions.map((a) => {
      const d = by.get(a.operationId);
      return d === undefined
        ? { ...a, policy: 'block' as const, policyReason: 'Not granted to this session.' }
        : { ...a, policy: d.decision, policyReason: d.reason };
    }),
  };
}
