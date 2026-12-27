// BackendAdapter for the company's existing REST endpoints. Each operation the manifest names maps to a
// method and a path template; path parameters are encoded, query and body keys are allowlisted per op.
// The proxy's service credential is sent server-side only; the agent never sees it.
import type { BackendAuth } from './backend-config';
import { BackendError, type BackendAdapter, type BackendContext, type ReadOptions } from './types';

export interface RestOp {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** e.g. `/invoices/{id}/refunds` */
  readonly path: string;
  readonly query?: readonly string[];
  readonly body?: readonly string[];
  /** The body goes as form fields (`application/x-www-form-urlencoded`), as Stripe's API takes it, not JSON. */
  readonly form?: true;
  /** A GraphQL operation: POSTed to `path` (usually the endpoint itself, '') as `{ query, variables }`. */
  readonly graphql?: GraphqlCall;
}

export interface GraphqlCall {
  readonly kind: 'query' | 'mutation';
  readonly field: string;
  readonly document: string;
  readonly args: readonly string[];
  /** The argument that takes the record's id, which Cordon passes as `id`. */
  readonly idArg?: string;
  /** The one input-object argument a mutation takes: the action's inputs go inside it. */
  readonly input?: string;
  readonly unwrap?: 'nodes' | 'edges';
  /** The input object's fields: only these go inside it (the widget's parameters ride along with every action). */
  readonly inputFields?: readonly string[];
}

/** The variables of a GraphQL call, from what Cordon passes: the record's id, filters or an action's inputs. */
export function graphqlVariables(g: GraphqlCall, values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const vars: Record<string, unknown> = {};
  for (const a of g.args) {
    if (a === g.input) continue;
    const v = Object.hasOwn(values, a) ? values[a] : a === g.idArg ? values.id : undefined;
    if (v !== undefined) vars[a] = v;
  }
  if (g.input !== undefined) vars[g.input] = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== undefined && k !== g.idArg && !(k === 'id' && g.idArg !== undefined) && !g.args.includes(k) && (g.inputFields === undefined || g.inputFields.includes(k))));
  return vars;
}

interface Sel { readonly name: string; readonly head: string; readonly children?: Sel[] }

/** The selection set Cordon wrote (`id address { city } zones(first: 100) { edges { node { id } } }`), as a tree. */
function parseSelection(src: string): Sel[] | undefined {
  let i = 0;
  const ws = () => { while (i < src.length && /\s/.test(src[i] ?? '')) i++; };
  const set = (): Sel[] | undefined => {
    const out: Sel[] = [];
    for (;;) {
      ws();
      if (i >= src.length || src[i] === '}') return out;
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      if (m === null) return undefined;
      const start = i;
      i += m[0].length;
      ws();
      if (src[i] === '(') {
        const close = src.indexOf(')', i);
        if (close < 0) return undefined;
        i = close + 1;
        ws();
      }
      const head = src.slice(start, i).trim();
      if (src[i] === '{') {
        i++;
        const children = set();
        if (children === undefined || src[i] !== '}') return undefined;
        i++;
        out.push({ name: m[0], head, children });
      } else out.push({ name: m[0], head });
    }
  };
  const tree = set();
  return tree !== undefined && i === src.length ? tree : undefined;
}

const print = (sels: readonly Sel[]): string => sels.map((s) => (s.children === undefined ? s.head : `${s.head} { ${print(s.children)} }`)).join(' ');

/** Only what these paths name: a path to an object keeps all of it, a path to a plain value keeps just that. */
function prune(sels: readonly Sel[], paths: readonly (readonly string[])[]): Sel[] {
  const out: Sel[] = [];
  for (const s of sels) {
    const mine = paths.filter((p) => p[0] === s.name);
    if (mine.length === 0) continue;
    if (mine.some((p) => p.length === 1) || s.children === undefined) { out.push(s); continue; }
    // A connection inside the record: its paths pass through edges and node (or nodes) as the API answers.
    const kept = prune(s.children, mine.map((p) => p.slice(1)));
    if (kept.length > 0) out.push({ ...s, children: kept });
  }
  return out;
}

const FIELD_PATH = /^[A-Za-z_][A-Za-z0-9_]{0,79}(\[\])?(\.[A-Za-z_][A-Za-z0-9_]{0,79}(\[\])?){0,5}$/;

/**
 * Cordon's own document for the operation, asking for only what these fields name (dot paths from each record,
 * `[]` marking a list, inside a connection's nodes or edges). Undefined when the document is not one Cordon
 * wrote, a path is not plain, or nothing it asks for is named, so the caller sends the whole document.
 */
export function graphqlDocumentFor(g: GraphqlCall, fields: readonly string[]): string | undefined {
  if (fields.length === 0 || !fields.every((f) => FIELD_PATH.test(f))) return undefined;
  const at = g.document.indexOf(`{ ${g.field}`);
  if (at < 0) return undefined;
  let end = at + 2 + g.field.length;
  if (g.document[end] === '(') {
    const close = g.document.indexOf(')', end);
    if (close < 0) return undefined;
    end = close + 1;
  }
  const rest = g.document.slice(end).trim();
  if (!rest.startsWith('{') || !rest.endsWith('} }')) return undefined;
  const tree = parseSelection(rest.slice(1, -3).trim());
  if (tree === undefined) return undefined;
  const wrap = g.unwrap === 'nodes' ? ['nodes'] : g.unwrap === 'edges' ? ['edges', 'node'] : [];
  const paths = fields.map((f) => [...wrap, ...f.split('.').map((p) => p.replace(/\[\]$/, ''))]);
  const kept = prune(tree, paths);
  if (kept.length === 0) return undefined;
  return `${g.document.slice(0, end)} { ${print(kept)} } }`;
}

/** The field's value from a GraphQL answer, with a connection's records taken out of `nodes` or `edges`. */
function graphqlValue(g: GraphqlCall, answer: unknown): { value: unknown; errors: unknown[] } {
  const a = typeof answer === 'object' && answer !== null ? (answer as { data?: Record<string, unknown> | null; errors?: unknown }) : {};
  const errors = Array.isArray(a.errors) ? a.errors : [];
  let value = a.data !== null && typeof a.data === 'object' && Object.hasOwn(a.data, g.field) ? a.data[g.field] : undefined;
  if (value !== null && typeof value === 'object' && g.unwrap === 'nodes') value = (value as { nodes?: unknown }).nodes;
  else if (value !== null && typeof value === 'object' && g.unwrap === 'edges') {
    const edges = (value as { edges?: unknown }).edges;
    value = Array.isArray(edges) ? edges.map((e) => (typeof e === 'object' && e !== null ? (e as { node?: unknown }).node : undefined)).filter((n) => n !== undefined && n !== null) : edges;
  }
  return { value, errors };
}
const notFound = (errors: readonly unknown[]) => errors.some((e) => {
  const code = typeof e === 'object' && e !== null ? (e as { extensions?: { code?: unknown } }).extensions?.code : undefined;
  return typeof code === 'string' && /not_?found/i.test(code);
});

export interface RestBackendOptions {
  readonly baseUrl: string;
  /** A static bearer key. Use `auth` instead for OAuth client credentials or no auth. */
  readonly serviceKey?: string;
  readonly auth?: BackendAuth;
  /** Headers that carry the tenant and the user to the backend. Defaults x-tenant-id and x-user-id. */
  readonly tenantHeader?: string;
  readonly userHeader?: string;
  /** Send the tenant and user headers (default true). Off for a third party that should not learn who asks. */
  readonly sendIdentity?: boolean;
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

/**
 * An operation's address under the API's: the path is appended to the API's own path, as OpenAPI paths sit
 * under their server (`https://app.example.com/bff` + `/v2/alerts`), never in place of it.
 */
export function joinUrl(base: string, path: string): URL {
  const url = new URL(base);
  if (path === '') return url;
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
  url.search = '';
  return url;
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
  const identity = (ctx: BackendContext): Record<string, string> => (o.sendIdentity === false ? {} : { [tenantHeader]: ctx.tenantId, [userHeader]: ctx.userId });
  const callGraphql = async (op: RestOp, g: GraphqlCall, values: Readonly<Record<string, unknown>>, ctx: BackendContext, opts?: ReadOptions) => {
    const document = (opts?.fields === undefined ? undefined : graphqlDocumentFor(g, opts.fields)) ?? g.document;
    const url = joinUrl(o.baseUrl, op.path);
    const auth = await authHeaders(ctx);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {
          ...auth, ...identity(ctx), accept: 'application/json', 'content-type': 'application/json',
          ...(ctx.idempotencyKey === undefined || g.kind === 'query' ? {} : { 'idempotency-key': ctx.idempotencyKey }),
        },
        body: JSON.stringify({ query: document, variables: graphqlVariables(g, values), operationName: `Cordon_${g.field}` }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
        redirect: 'error',
      });
    } catch {
      throw new BackendError('unavailable', 'backend unreachable');
    }
    const text = await readCapped(res, o.maxBytes ?? 5 * 1024 * 1024);
    let parsed: unknown;
    try {
      parsed = text === '' ? null : JSON.parse(text);
    } catch {
      throw new BackendError('bad_response', 'backend returned non-JSON');
    }
    const { value, errors } = graphqlValue(g, parsed);
    // GraphQL answers 200 with `errors` for a failed field: the call failed if the field came back empty.
    const failed = !res.ok || (errors.length > 0 && (value === undefined || value === null));
    // A mutation can also answer with its own list of what went wrong (`{ errors: [...] }` in Saleor's payloads,
    // `userErrors` in Shopify's): it did not happen.
    const own = g.kind === 'mutation' && typeof value === 'object' && value !== null
      ? ['errors', 'userErrors'].map((k) => (value as Record<string, unknown>)[k]).find((x): x is unknown[] => Array.isArray(x) && x.length > 0)
      : undefined;
    if (!failed && own !== undefined) return { status: 422, ok: false, body: { errors: own }, graphql: true as const };
    return { status: failed && notFound(errors) ? 404 : res.status, ok: !failed, body: failed ? { errors } : (value ?? null), graphql: true as const };
  };
  const call = async (opName: string, values: Readonly<Record<string, unknown>>, ctx: BackendContext, opts?: ReadOptions): Promise<{ status: number; ok: boolean; body: unknown; graphql?: true }> => {
    const op = Object.hasOwn(o.ops, opName) ? o.ops[opName] : undefined;
    if (op === undefined) throw new BackendError('unknown_op', `unknown op ${opName}`);
    if (op.graphql !== undefined) return callGraphql(op, op.graphql, values, ctx, opts);
    const { path, used } = buildPath(op.path, values);
    const url = joinUrl(o.baseUrl, path);
    for (const q of op.query ?? []) {
      const v = values[q];
      if (!used.has(q) && (typeof v === 'string' || typeof v === 'number')) url.searchParams.set(q, String(v));
    }
    // A GET never carries a body (Stripe's description gives its list reads an empty form one).
    const sent = op.body === undefined || op.method === 'GET' ? undefined : op.body.filter((k) => values[k] !== undefined).map((k) => [k, values[k]] as const);
    const body = sent === undefined ? undefined
      : op.form === true ? new URLSearchParams(sent.filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean').map(([k, v]): [string, string] => [k, String(v)])).toString()
      : JSON.stringify(Object.fromEntries(sent));
    const auth = await authHeaders(ctx);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: op.method,
        headers: {
          ...auth, ...identity(ctx), accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': op.form === true ? 'application/x-www-form-urlencoded' : 'application/json' }),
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
    async read(op, params, ctx, opts) {
      const r = await call(op, params, ctx, opts);
      if (r.status === 404 || (r.graphql === true && r.ok && r.body === null)) throw new BackendError('not_found', 'not found');
      if (!r.ok) throw new BackendError('unavailable', `backend answered ${String(r.status)}`);
      return r.body;
    },
    async execute(op, input, ctx) {
      const { status, ok, body } = await call(op, input, ctx);
      return { status, ok, body };
    },
  };
}

/**
 * Several backends as one: an operation named `name.op` goes to the backend registered as `name` (a BFF, a
 * third-party API), any other to the main one.
 */
export function routeBackends(main: BackendAdapter, others: Readonly<Record<string, BackendAdapter>>): BackendAdapter {
  const pick = (op: string): [BackendAdapter, string] => {
    const dot = op.indexOf('.');
    const name = dot > 0 ? op.slice(0, dot) : '';
    const other = Object.hasOwn(others, name) ? others[name] : undefined;
    return other === undefined ? [main, op] : [other, op.slice(dot + 1)];
  };
  return {
    read: (op, params, ctx, opts) => { const [b, name] = pick(op); return b.read(name, params, ctx, opts); },
    execute: (op, input, ctx) => { const [b, name] = pick(op); return b.execute(name, input, ctx); },
  };
}
