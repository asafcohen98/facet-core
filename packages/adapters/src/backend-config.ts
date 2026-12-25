// Connecting the company's own REST backend without code: the operations come from its OpenAPI file
// (operationId → method, path, query and body keys) or from a small YAML file, and the proxy
// authenticates with a short-lived token Cordon signs per call, OAuth 2.0 client credentials, or a
// static service key.
import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { parse } from 'yaml';
import { z } from 'zod';
import type { RestOp } from './rest';
import { BackendError, type BackendContext } from './types';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
/** An operationId as APIs write them: `listInvoices`, `repos/list-for-org`, `GET_alerts-alert_id`. */
const OP_NAME = /^[A-Za-z][A-Za-z0-9_./-]{0,119}$/;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : undefined);

/** Follows a local `#/components/...` reference (one level of indirection at a time, at most 10). */
function deref(spec: Json, v: unknown): Json | undefined {
  let cur = obj(v);
  for (let i = 0; i < 10 && cur !== undefined && typeof cur.$ref === 'string'; i++) {
    const ref = cur.$ref;
    if (!ref.startsWith('#/')) return undefined;
    let node: unknown = spec;
    // A reference can step through arrays too (`.../allOf/0/properties/...`).
    for (const part of ref.slice(2).split('/')) node = typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    cur = obj(node);
  }
  return cur;
}

const GraphqlCallSchema = z.object({
  kind: z.enum(['query', 'mutation']), field: z.string().regex(NAME), document: z.string().min(1).max(20_000),
  args: z.array(z.string().regex(NAME)).max(50), idArg: z.string().regex(NAME).optional(), input: z.string().regex(NAME).optional(), unwrap: z.enum(['nodes', 'edges']).optional(),
  inputFields: z.array(z.string().regex(NAME)).max(100).optional(),
});
/** An operation the API description built from a GraphQL schema carries what to send (see @facet/manifest's loadApiDescription). */
function graphqlCallOf(v: unknown): RestOp['graphql'] {
  if (v === undefined) return undefined;
  const r = GraphqlCallSchema.safeParse(v);
  if (!r.success) throw new Error('x-cordon-graphql: not a GraphQL operation Cordon can send');
  const g = r.data;
  return { kind: g.kind, field: g.field, document: g.document, args: g.args, ...(g.idArg === undefined ? {} : { idArg: g.idArg }), ...(g.input === undefined ? {} : { input: g.input }), ...(g.unwrap === undefined ? {} : { unwrap: g.unwrap }), ...(g.inputFields === undefined ? {} : { inputFields: g.inputFields }) };
}

/**
 * Every operation with an operationId in an OpenAPI 3 document, as REST operations: query keys from its
 * `in: query` parameters, body keys from the properties of its JSON request body.
 */
export function opsFromOpenApi(specText: string | Record<string, unknown>): Record<string, RestOp> {
  const spec = typeof specText === 'string' ? obj(parse(specText, { maxAliasCount: 0 })) : obj(specText);
  const paths = obj(spec?.paths);
  if (spec === undefined || paths === undefined) throw new Error('not an OpenAPI document: no paths');
  // A body made of `allOf` parts (Medusa's update bodies, generated SDK schemas) takes the keys of every part.
  const bodyKeys = (doc: Json, s: Json, depth = 0): string[] => {
    const own = Object.keys(obj(s.properties) ?? {});
    if (!Array.isArray(s.allOf) || depth > 5) return own;
    const parts = s.allOf.map((x) => deref(doc, obj(x))).filter((x): x is Json => x !== undefined);
    return [...new Set([...parts.flatMap((x) => bodyKeys(doc, x, depth + 1)), ...own])];
  };
  const ops: Record<string, RestOp> = {};
  for (const [path, item] of Object.entries(paths)) {
    const pathItem = obj(item);
    if (pathItem === undefined) continue;
    const shared = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    for (const m of METHODS) {
      const op = obj(pathItem[m]);
      const id = op?.operationId;
      if (op === undefined || typeof id !== 'string') continue;
      // An operationId no manifest can name is left out rather than failing the whole backend.
      if (!OP_NAME.test(id)) continue;
      if (Object.hasOwn(ops, id)) throw new Error(`operationId ${id} appears twice`);
      const params = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])].map((p) => deref(spec, p)).filter((p): p is Json => p !== undefined);
      const query = params.filter((p) => p.in === 'query' && typeof p.name === 'string').map((p) => p.name as string);
      const content = obj(deref(spec, op.requestBody)?.content);
      const jsonBody = content === undefined ? undefined : (content['application/json'] ?? Object.entries(content).find(([t]) => /^application\/json\b|\+json\b|^\*\/\*$/.test(t))?.[1]);
      // An operation that takes form fields only (Stripe's) gets its body as form fields.
      const formBody = jsonBody === undefined ? content?.['application/x-www-form-urlencoded'] : undefined;
      const media = jsonBody ?? formBody;
      const schema = deref(spec, obj(obj(media)?.schema));
      const body = schema === undefined ? undefined : bodyKeys(spec, schema);
      const graphql = graphqlCallOf(op['x-cordon-graphql']);
      if (graphql !== undefined) { ops[id] = { method: 'POST', path: '', graphql }; continue; }
      ops[id] = { method: m.toUpperCase() as RestOp['method'], path, ...(query.length === 0 ? {} : { query }), ...(body === undefined ? {} : { body }), ...(formBody !== undefined && body !== undefined ? { form: true as const } : {}) };
    }
  }
  return ops;
}

const OpsFile = z.strictObject({
  ops: z.record(z.string().regex(OP_NAME), z.strictObject({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().regex(/^\/[A-Za-z0-9_\-./{}]*$/),
    query: z.array(z.string().regex(NAME)).max(30).optional(),
    body: z.array(z.string().regex(NAME)).max(50).optional(),
    form: z.literal(true).optional(),
  })),
});

/** A YAML file `ops: { name: { method, path, query?, body? } }`, for a backend without an OpenAPI file. */
export function opsFromYaml(text: string): Record<string, RestOp> {
  const r = OpsFile.safeParse(parse(text, { maxAliasCount: 0 }));
  if (!r.success) throw new Error(`backend ops file: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return Object.fromEntries(Object.entries(r.data.ops).map(([k, v]) => [k, { method: v.method, path: v.path, ...(v.query === undefined ? {} : { query: v.query }), ...(v.body === undefined ? {} : { body: v.body }), ...(v.form === undefined ? {} : { form: v.form }) }]));
}

/** How the proxy proves itself to the backend. Given the call's context where the method needs it. */
export interface BackendAuth {
  headers(ctx?: BackendContext): Promise<Readonly<Record<string, string>>>;
}

export interface CordonAssertionOptions {
  /** Cordon's Ed25519 signing key (the one its JWKS publishes) and its key id. */
  readonly key: { readonly privateKey: Parameters<SignJWT['sign']>[0]; readonly kid: string };
  /** Who the tokens say they are from (Cordon's public URL). */
  readonly issuer: string;
  /** The backend's own name for itself: tokens for one backend are refused by another. */
  readonly audience: string;
  /** Lifetime in seconds. Default 60. */
  readonly ttlSeconds?: number;
  readonly clock?: () => number;
}

/**
 * A short-lived token per call, signed by Cordon, in place of a standing service key: it names the
 * tenant, the person, the agent acting for them (`act`, RFC 8693) and the activity log entry it belongs
 * to (`audit_ref`), so the backend can check each call on its own and a leaked token is worth a minute.
 * The backend verifies it with Cordon's JWKS (/.well-known/jwks.json).
 */
export function cordonAssertionAuth(o: CordonAssertionOptions): BackendAuth {
  const now = o.clock ?? Date.now;
  const ttl = o.ttlSeconds ?? 60;
  return {
    async headers(ctx) {
      if (ctx === undefined) throw new Error('a Cordon assertion needs the call context');
      const iat = Math.floor(now() / 1000);
      const token = await new SignJWT({
        tenant_id: ctx.tenantId,
        ...(ctx.agent === undefined ? {} : { act: { sub: ctx.agent } }),
        ...(ctx.requestId === undefined ? {} : { audit_ref: ctx.requestId }),
      })
        .setProtectedHeader({ alg: 'Ed25519', kid: o.key.kid, typ: 'cordon-assertion+jwt' })
        .setIssuer(o.issuer).setAudience(o.audience).setSubject(ctx.userId).setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(iat + ttl)
        .sign(o.key.privateKey);
      return { authorization: `Bearer ${token}` };
    },
  };
}

/** Header names an API may take its key in: `authorization` (as `Bearer`), or one of its own such as `x-api-key`. */
const HEADER = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const RESERVED = /^(host|content-length|content-type|cookie|connection|transfer-encoding|x-tenant-id|x-user-id|idempotency-key)$/i;

/** A static key, as `Authorization: Bearer <key>`, or in the API's own header (`x-api-key: <key>`). */
export const serviceKeyAuth = (key: string, header?: string): BackendAuth => {
  if (key.trim() === '') throw new Error('the backend service key is empty');
  if (header !== undefined && (!HEADER.test(header) || RESERVED.test(header))) throw new Error(`a key can't go in the ${header} header`);
  const h = header === undefined || header.toLowerCase() === 'authorization' ? { authorization: `Bearer ${key}` } : { [header.toLowerCase()]: key };
  return { headers: () => Promise.resolve(h) };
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

/** What a backend learns from a verified Cordon assertion. */
export interface CordonCaller {
  readonly tenantId: string;
  readonly userId: string;
  readonly agent?: string;
  readonly auditRef?: string;
}

export interface CordonAssertionVerifierOptions {
  /** Cordon's keys: createRemoteJWKSet(new URL('<cordon>/.well-known/jwks.json')), or a local key set in tests. */
  readonly keys: JWTVerifyGetKey;
  readonly issuer: string;
  readonly audience: string;
  readonly clock?: () => number;
}

/** For the backend's side: checks a Cordon assertion and returns who the call is for. Throws on anything else. */
export function createCordonAssertionVerifier(o: CordonAssertionVerifierOptions): (token: string) => Promise<CordonCaller> {
  return async (token) => {
    const { payload } = await jwtVerify(token, o.keys, {
      issuer: o.issuer, audience: o.audience, algorithms: ['Ed25519', 'EdDSA'], typ: 'cordon-assertion+jwt',
      requiredClaims: ['sub', 'exp', 'iat', 'jti', 'tenant_id'], maxTokenAge: 120, clockTolerance: 5,
      ...(o.clock === undefined ? {} : { currentDate: new Date(o.clock()) }),
    });
    const tenant = payload.tenant_id;
    if (typeof tenant !== 'string' || tenant === '' || typeof payload.sub !== 'string') throw new Error('malformed Cordon assertion');
    const act = payload.act as { sub?: unknown } | undefined;
    const agent = typeof act?.sub === 'string' ? act.sub : undefined;
    const ref = typeof payload.audit_ref === 'string' ? payload.audit_ref : undefined;
    return { tenantId: tenant, userId: payload.sub, ...(agent === undefined ? {} : { agent }), ...(ref === undefined ? {} : { auditRef: ref }) };
  };
}
