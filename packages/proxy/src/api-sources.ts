// Where Cordon reads each API's description, before anything else uses it. A description can be a file
// (OpenAPI 3, Swagger 2.0 or a GraphQL schema), a URL, or `auto`:
//  - for an OpenAPI API, `auto` asks the running service at the paths frameworks serve it on
//    (FastAPI /openapi.json, Spring /v3/api-docs, .NET 9 /openapi/v1.json, NestJS /api-json, Swashbuckle,
//    PostgREST and Supabase at the root, and more);
//  - for a GraphQL API, `auto` sends the standard introspection query to its endpoint.
// What it fetches is turned into an OpenAPI 3 file in a temporary folder and the setting points there, so
// the rest of the proxy reads files as before. FACET_OPENAPI becomes every API's operations in one document
// (the other APIs' named `name.operationId`), for the manifest's contract check and the console.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadApiDescription, mergeApiDescriptions, serverBasePath, type ApiPart } from '@facet/manifest';
import { getIntrospectionQuery } from 'graphql';
import { mainApiAuth, mainApiSpec, otherApisFromEnv, type ApiAuth } from './config';

/** Where frameworks serve their OpenAPI document, tried in this order for `auto`. */
export const SPEC_PATHS = [
  'openapi.json', 'openapi.yaml', // FastAPI, Hono, Elysia, Litestar, many others
  'v3/api-docs', // Spring (springdoc)
  'openapi/v1.json', // ASP.NET Core 9
  'swagger/v1/swagger.json', // Swashbuckle
  'api-json', 'api/docs-json', // NestJS (SwaggerModule.setup('api'))
  'swagger.json', 'api-docs', 'v2/api-docs', 'docs/openapi.json', 'api/openapi.json', 'api/schema/', // swagger-jsdoc, springfox, Django (drf-spectacular)
  '', // PostgREST and Supabase answer at the root
] as const;

const MAX_BYTES = 20 * 1024 * 1024;
const isUrl = (v: string) => /^https?:\/\//i.test(v);
const isRemote = (v: string) => isUrl(v) || v === 'auto';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ResolveDeps {
  readonly fetchImpl?: typeof fetch;
  readonly readFile?: (path: string) => string;
  /** Where fetched and converted descriptions are written. Default: a new temporary folder. */
  readonly dir?: string;
  readonly timeoutMs?: number;
}

/** Headers to fetch a description with: the API's own key when it has a static one. A per-call token can't be made yet. */
function staticHeaders(a: ApiAuth): Record<string, string> {
  return a.kind === 'service-key' ? { authorization: `Bearer ${a.key}` } : {};
}

async function get(url: string, init: RequestInit, deps: ResolveDeps): Promise<{ ok: boolean; status: number; text: string }> {
  const res = await (deps.fetchImpl ?? fetch)(url, { ...init, signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000) });
  const len = Number(res.headers.get('content-length') ?? '0');
  if (len > MAX_BYTES) throw new Error(`${url} is over ${String(MAX_BYTES / 1024 / 1024)} MB`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error(`${url} is over ${String(MAX_BYTES / 1024 / 1024)} MB`);
  return { ok: res.ok, status: res.status, text };
}

const under = (base: string, path: string) => new URL(path, base.endsWith('/') ? base : `${base}/`).toString();

/** Fetches one API's description: a URL as it is, `auto` by the framework paths or by introspection. */
export async function fetchDescription(source: string, api: { url: string; graphql: boolean; auth: ApiAuth }, deps: ResolveDeps = {}): Promise<{ text: string; from: string }> {
  const accept = { accept: 'application/json, application/yaml;q=0.9, text/plain;q=0.5' };
  // The API's key goes only to the API's own address, never to where a description is hosted elsewhere.
  const sameOrigin = (u: string) => new URL(u).origin === new URL(api.url).origin;
  const headersFor = (u: string) => ({ ...accept, ...(sameOrigin(u) ? staticHeaders(api.auth) : {}) });
  if (api.graphql && source === 'auto') {
    const r = await get(api.url, { method: 'POST', headers: { ...headersFor(api.url), 'content-type': 'application/json' }, body: JSON.stringify({ query: getIntrospectionQuery() }) }, deps);
    if (!r.ok) throw new Error(`the GraphQL endpoint ${api.url} answered ${String(r.status)} to the introspection query (is introspection turned off? then give the schema file)`);
    return { text: r.text, from: api.url };
  }
  if (source !== 'auto') {
    const r = await get(source, { headers: headersFor(source) }, deps);
    if (!r.ok) throw new Error(`${source} answered ${String(r.status)}`);
    return { text: r.text, from: source };
  }
  const tried: string[] = [];
  for (const p of SPEC_PATHS) {
    const url = under(api.url, p);
    tried.push(`/${p}`);
    try {
      const r = await get(url, { headers: headersFor(url) }, deps);
      if (!r.ok) continue;
      // Only a real description counts: a page or another JSON answer at that path is skipped.
      const d = loadApiDescription(r.text);
      if (d.kind !== 'graphql') return { text: r.text, from: url };
    } catch {
      // unreachable or not a description: try the next path
    }
  }
  throw new Error(`no OpenAPI document found under ${api.url} (tried ${tried.join(', ')}); give its URL or file instead of auto`);
}

export interface ResolvedApi {
  readonly name: string;
  /** What the setting said: a file, a URL or auto. */
  readonly source: string;
  readonly kind: 'openapi' | 'swagger2' | 'graphql' | 'ops';
  readonly operations: number;
}

/**
 * Fetches and converts every API description the settings point to, and rewrites the settings to the
 * files it wrote. Changes `env` in place. Returns what it found, for the start-up log and the Stack page.
 */
export async function resolveApiSources(env: Record<string, string | undefined>, deps: ResolveDeps = {}): Promise<ResolvedApi[]> {
  const readFile = deps.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  let dir = deps.dir;
  const write = (name: string, doc: unknown) => {
    dir ??= mkdtempSync(join(tmpdir(), 'cordon-api-'));
    const text = JSON.stringify(doc);
    const file = join(dir, `${name}-${createHash('sha256').update(text).digest('hex').slice(0, 12)}.json`);
    writeFileSync(file, text);
    return file;
  };
  const load = async (source: string, api: { name: string; url: string; graphql: boolean; auth: ApiAuth }) => {
    try {
      const text = isRemote(source) ? (await fetchDescription(source, api, deps)).text : readFile(source);
      return loadApiDescription(text);
    } catch (e) {
      throw new Error(`${api.name === 'main' ? 'the API' : `the ${api.name} API`}'s description (${source}): ${message(e)}`, { cause: e });
    }
  };
  const count = (doc: Record<string, unknown>) => Object.values((doc.paths ?? {}) as Record<string, Record<string, unknown>>).reduce((n, pi) => n + Object.values(pi).filter((o) => typeof (o as { operationId?: unknown } | null)?.operationId === 'string').length, 0);

  const out: ResolvedApi[] = [];
  const parts: ApiPart[] = [];
  const mainSource = mainApiSpec(env);
  if (mainSource !== undefined && mainSource !== '') {
    const url = env.CORDON_BACKEND_URL ?? env.BILLING_URL ?? 'http://127.0.0.1:4200';
    const graphql = env.CORDON_BACKEND_GRAPHQL !== undefined;
    const d = await load(mainSource, { name: 'main', url, graphql, auth: safeAuth(() => mainApiAuth(env)) });
    // The main API's paths keep the path they are served under, so a lifted widget's calls map onto them.
    parts.push({ basePath: d.kind === 'graphql' ? '' : serverBasePath(d.doc), doc: d.doc });
    out.push({ name: 'main', source: mainSource, kind: d.kind, operations: count(d.doc) });
    if (isRemote(mainSource) || d.kind !== 'openapi') {
      env.CORDON_BACKEND_OPENAPI = write('main', d.doc);
      delete env.CORDON_BACKEND_GRAPHQL;
    }
    env.CORDON_BACKEND_SPEC_SOURCE ??= mainSource;
    env.CORDON_BACKEND_SPEC_KIND = d.kind;
  } else if (env.CORDON_BACKEND_OPS !== undefined) out.push({ name: 'main', source: env.CORDON_BACKEND_OPS, kind: 'ops', operations: 0 });

  const others = otherApisFromEnv(env);
  if (others.length > 0) {
    const resolved = [];
    for (const a of others) {
      const source = a.graphql ?? a.openapi;
      if (source === undefined) { resolved.push(a); out.push({ name: a.name, source: a.ops ?? '', kind: 'ops', operations: 0 }); continue; }
      const d = await load(source, { name: a.name, url: a.url, graphql: a.graphql !== undefined, auth: a.auth });
      const file = isRemote(source) || d.kind !== 'openapi' ? write(a.name, d.doc) : source;
      parts.push({ prefix: a.name, basePath: d.kind === 'graphql' ? `/${a.name}` : new URL(a.url).pathname, doc: d.doc });
      out.push({ name: a.name, source, kind: d.kind, operations: count(d.doc) });
      const { graphql: _g, openapi: _o, ...rest } = a;
      resolved.push({ ...rest, openapi: file });
    }
    env.CORDON_APIS = JSON.stringify(resolved);
    env.CORDON_APIS_SOURCES ??= JSON.stringify(out.filter((r) => r.name !== 'main'));
  }

  // One document with every API's operations, for the contract check and the console.
  if (parts.length > 0 && (parts.length > 1 || out[0]?.kind !== 'openapi' || isRemote(out[0].source))) env.FACET_OPENAPI = write('all', mergeApiDescriptions(parts));
  else if (parts.length === 1 && mainSource !== undefined) env.FACET_OPENAPI ??= env.CORDON_BACKEND_OPENAPI;
  return out;
}

/** The main API's auth for fetching its description, or none when it can't be worked out yet. */
function safeAuth(f: () => ApiAuth): ApiAuth {
  try {
    return f();
  } catch {
    return { kind: 'none' };
  }
}
