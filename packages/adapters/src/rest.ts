// BackendAdapter for the company's existing REST endpoints. Each operation the manifest names maps to a
// method and a path template; path parameters are encoded, query and body keys are allowlisted per op.
// The proxy's service credential is sent server-side only; the agent never sees it.
import type { BackendAuth } from './backend-config';
import { BackendError, type BackendAdapter, type BackendContext } from './types';

export interface RestOp {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** e.g. `/invoices/{id}/refunds` */
  readonly path: string;
  readonly query?: readonly string[];
  readonly body?: readonly string[];
}

export interface RestBackendOptions {
  readonly baseUrl: string;
  /** A static bearer key. Use `auth` instead for OAuth client credentials or no auth. */
  readonly serviceKey?: string;
  readonly auth?: BackendAuth;
  /** Headers that carry the tenant and the user to the backend. Defaults x-tenant-id and x-user-id. */
  readonly tenantHeader?: string;
  readonly userHeader?: string;
  readonly ops: Readonly<Record<string, RestOp>>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (res.body === null) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new BackendError('bad_response', 'backend response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function buildPath(template: string, params: Readonly<Record<string, unknown>>): { path: string; used: Set<string> } {
  const used = new Set<string>();
  // Cordon passes a record's id as `id`. An API that names it otherwise (`{alertId}`, `{invoice_id}`) gets
  // it in the one path parameter left unfilled, so its own OpenAPI file works as it is.
  const names = [...template.matchAll(/\{([A-Za-z0-9_.-]+)\}/g)].map((m) => m[1] ?? '');
  const unfilled = names.filter((n) => typeof params[n] !== 'string' && typeof params[n] !== 'number');
  const idFor = unfilled.length === 1 && !names.includes('id') && (typeof params.id === 'string' || typeof params.id === 'number') ? unfilled[0] : undefined;
  const path = template.replace(/\{([A-Za-z0-9_.-]+)\}/g, (_m, name: string) => {
    if (name === idFor) {
      used.add('id');
      used.add(name);
      return encodeURIComponent(String(params.id));
    }
    const v = params[name];
    if (typeof v !== 'string' && typeof v !== 'number') throw new BackendError('bad_response', `missing path parameter ${name}`);
    used.add(name);
    return encodeURIComponent(String(v));
  });
  return { path, used };
}

export function createRestBackend(o: RestBackendOptions): BackendAdapter {
  const doFetch = o.fetch ?? fetch;
  if (o.auth === undefined && o.serviceKey === undefined) throw new Error('the REST backend needs a serviceKey or an auth');
  const auth0 = o.auth;
  const authHeaders: (ctx: BackendContext) => Promise<Readonly<Record<string, string>>> = auth0 === undefined
    ? () => Promise.resolve({ authorization: `Bearer ${o.serviceKey ?? ''}` })
    : (ctx) => auth0.headers(ctx);
  const tenantHeader = o.tenantHeader ?? 'x-tenant-id';
  const userHeader = o.userHeader ?? 'x-user-id';
  const call = async (opName: string, values: Readonly<Record<string, unknown>>, ctx: BackendContext) => {
    const op = Object.hasOwn(o.ops, opName) ? o.ops[opName] : undefined;
    if (op === undefined) throw new BackendError('unknown_op', `unknown op ${opName}`);
    const { path, used } = buildPath(op.path, values);
    const url = new URL(path, o.baseUrl);
    for (const q of op.query ?? []) {
      const v = values[q];
      if (!used.has(q) && (typeof v === 'string' || typeof v === 'number')) url.searchParams.set(q, String(v));
    }
    const body = op.body === undefined ? undefined : JSON.stringify(Object.fromEntries(op.body.filter((k) => values[k] !== undefined).map((k) => [k, values[k]])));
    const auth = await authHeaders(ctx);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: op.method,
        headers: {
          ...auth, [tenantHeader]: ctx.tenantId, [userHeader]: ctx.userId, accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          // The same key for the same action (Cordon derives it from the capability or the approval), so a retry never runs twice.
          ...(ctx.idempotencyKey === undefined || op.method === 'GET' ? {} : { 'idempotency-key': ctx.idempotencyKey }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
        redirect: 'error',
      });
    } catch {
      throw new BackendError('unavailable', 'backend unreachable');
    }
    const text = await readCapped(res, o.maxBytes ?? 5 * 1024 * 1024);
    let parsed: unknown = null;
    if (text !== '') {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new BackendError('bad_response', 'backend returned non-JSON');
      }
    }
    return { status: res.status, ok: res.ok, body: parsed };
  };
  return {
    async read(op, params, ctx) {
      const r = await call(op, params, ctx);
      if (r.status === 404) throw new BackendError('not_found', 'not found');
      if (!r.ok) throw new BackendError('unavailable', `backend answered ${String(r.status)}`);
      return r.body;
    },
    async execute(op, input, ctx) {
      return call(op, input, ctx);
    },
  };
}
