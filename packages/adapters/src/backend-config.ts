// Connecting the company's own REST backend without code: the operations come from its OpenAPI file
// (operationId → method, path, query and body keys) or from a small YAML file, and the proxy
// authenticates with a static service key or OAuth 2.0 client credentials.
import { parse } from 'yaml';
import { z } from 'zod';
import type { RestOp } from './rest';
import { BackendError } from './types';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : undefined);

/** Follows a local `#/components/...` reference (one level of indirection at a time, at most 10). */
function deref(spec: Json, v: unknown): Json | undefined {
  let cur = obj(v);
  for (let i = 0; i < 10 && cur !== undefined && typeof cur.$ref === 'string'; i++) {
    const ref = cur.$ref;
    if (!ref.startsWith('#/')) return undefined;
    let node: unknown = spec;
    for (const part of ref.slice(2).split('/')) node = obj(node)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    cur = obj(node);
  }
  return cur;
}

/**
 * Every operation with an operationId in an OpenAPI 3 document, as REST operations: query keys from its
 * `in: query` parameters, body keys from the properties of its JSON request body.
 */
export function opsFromOpenApi(specText: string): Record<string, RestOp> {
  const spec = obj(parse(specText, { maxAliasCount: 0 }));
  const paths = obj(spec?.paths);
  if (spec === undefined || paths === undefined) throw new Error('not an OpenAPI document: no paths');
  const ops: Record<string, RestOp> = {};
  for (const [path, item] of Object.entries(paths)) {
    const pathItem = obj(item);
    if (pathItem === undefined) continue;
    const shared = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    for (const m of METHODS) {
      const op = obj(pathItem[m]);
      const id = op?.operationId;
      if (op === undefined || typeof id !== 'string') continue;
      if (!NAME.test(id)) throw new Error(`operationId ${id} is not a plain name`);
      if (Object.hasOwn(ops, id)) throw new Error(`operationId ${id} appears twice`);
      const params = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])].map((p) => deref(spec, p)).filter((p): p is Json => p !== undefined);
      const query = params.filter((p) => p.in === 'query' && typeof p.name === 'string').map((p) => p.name as string);
      const schema = deref(spec, obj(obj(obj(deref(spec, op.requestBody)?.content)?.['application/json'])?.schema));
      const body = schema === undefined ? undefined : Object.keys(obj(schema.properties) ?? {});
      ops[id] = { method: m.toUpperCase() as RestOp['method'], path, ...(query.length === 0 ? {} : { query }), ...(body === undefined ? {} : { body }) };
    }
  }
  return ops;
}

const OpsFile = z.strictObject({
  ops: z.record(z.string().regex(NAME), z.strictObject({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().regex(/^\/[A-Za-z0-9_\-./{}]*$/),
    query: z.array(z.string().regex(NAME)).max(30).optional(),
    body: z.array(z.string().regex(NAME)).max(50).optional(),
  })),
});

/** A YAML file `ops: { name: { method, path, query?, body? } }`, for a backend without an OpenAPI file. */
export function opsFromYaml(text: string): Record<string, RestOp> {
  const r = OpsFile.safeParse(parse(text, { maxAliasCount: 0 }));
  if (!r.success) throw new Error(`backend ops file: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return Object.fromEntries(Object.entries(r.data.ops).map(([k, v]) => [k, { method: v.method, path: v.path, ...(v.query === undefined ? {} : { query: v.query }), ...(v.body === undefined ? {} : { body: v.body }) }]));
}

/** How the proxy proves itself to the backend. */
export interface BackendAuth {
  headers(): Promise<Readonly<Record<string, string>>>;
}

export const serviceKeyAuth = (key: string): BackendAuth => {
  if (key.trim() === '') throw new Error('the backend service key is empty');
  return { headers: () => Promise.resolve({ authorization: `Bearer ${key}` }) };
};

export const noBackendAuth: BackendAuth = { headers: () => Promise.resolve({}) };

export interface ClientCredentialsOptions {
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scope?: string;
  readonly audience?: string;
  readonly fetch?: typeof fetch;
  readonly clock?: () => number;
  readonly timeoutMs?: number;
}

/** OAuth 2.0 client credentials: a token kept until shortly before it expires, fetched again after. */
export function clientCredentialsAuth(o: ClientCredentialsOptions): BackendAuth {
  const now = o.clock ?? Date.now;
  let cached: { token: string; until: number } | undefined;
  let inflight: Promise<string> | undefined;
  const fetchToken = async (): Promise<string> => {
    const form = new URLSearchParams({ grant_type: 'client_credentials', ...(o.scope === undefined ? {} : { scope: o.scope }), ...(o.audience === undefined ? {} : { audience: o.audience }) });
    let res: Response;
    try {
      res = await (o.fetch ?? fetch)(o.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64')}` },
        body: form.toString(),
        signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
        redirect: 'error',
      });
    } catch {
      throw new BackendError('unavailable', 'the backend token endpoint is unreachable');
    }
    const b = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!res.ok || typeof b?.access_token !== 'string') throw new BackendError('unavailable', `the backend token endpoint answered ${String(res.status)}`);
    const ttl = typeof b.expires_in === 'number' && b.expires_in > 0 ? b.expires_in : 300;
    cached = { token: b.access_token, until: now() + Math.max(0, ttl - 30) * 1000 };
    return b.access_token;
  };
  return {
    async headers() {
      if (cached !== undefined && cached.until > now()) return { authorization: `Bearer ${cached.token}` };
      inflight ??= fetchToken().finally(() => { inflight = undefined; });
      return { authorization: `Bearer ${await inflight}` };
    },
  };
}
