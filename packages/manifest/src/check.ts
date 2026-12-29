// The contract check: the manifest against the backend's own OpenAPI description. It runs in CI, so a
// backend change that adds a field, renames one or drops an operation fails the build until someone
// decides what Cordon does with it. Cordon never sends an unlisted field either way; the check makes the
// decision explicit: map the new field, or list it as withheld.
import { isDelegate, type Manifest } from './index';

export interface Finding {
  readonly level: 'error' | 'warning';
  /** Where in the manifest, e.g. `widgets.invoices.fields.card_last4`. */
  readonly path: string;
  readonly message: string;
}

type Schema = { allOf?: Schema[]; $ref?: string; type?: string | string[]; enum?: unknown[]; items?: Schema; properties?: Record<string, Schema>; required?: string[] };
interface Param { name: string; in: string; $ref?: string }
interface Operation { parameters?: Param[]; requestBody?: undefined | { $ref?: string; content?: Record<string, { schema?: Schema }> }; responses?: Record<string, { $ref?: string; content?: Record<string, { schema?: Schema }> }> }
interface OpenApi { paths?: Record<string, Record<string, unknown>>; components?: Record<string, Record<string, unknown> | undefined> }

const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

/** Follows a local reference anywhere under `#/components/` (parameters, request bodies, responses, schemas). */
function deref<T extends { $ref?: string }>(doc: OpenApi, v: T | undefined, depth = 0): T | undefined {
  if (v?.$ref === undefined || depth > 10) return v;
  if (!v.$ref.startsWith('#/')) return undefined;
  let node: unknown = doc;
  for (const part of v.$ref.slice(2).split('/')) node = (node as Record<string, unknown> | undefined)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  return deref(doc, node as T | undefined, depth + 1);
}

function operations(doc: OpenApi): Map<string, Operation> {
  const out = new Map<string, Operation>();
  for (const item of Object.values(doc.paths ?? {})) {
    // Parameters shared by every operation on a path count as the operation's own.
    const shared = Array.isArray(item.parameters) ? (item.parameters as Param[]) : [];
    for (const m of METHODS) {
      const op = item[m] as (Operation & { operationId?: unknown }) | undefined;
      if (op === undefined || typeof op.operationId !== 'string') continue;
      const parameters = [...shared, ...(op.parameters ?? [])].map((p) => deref(doc, p)).filter((p): p is Param => typeof p?.name === 'string');
      out.set(op.operationId, { ...op, parameters, ...(op.requestBody === undefined ? {} : { requestBody: deref(doc, op.requestBody) }) });
    }
  }
  return out;
}

/** A schema with its reference followed and one level of allOf merged, as generated SDK schemas use it. */
function resolve(doc: OpenApi, s: Schema | undefined, depth = 0): Schema | undefined {
  const out = deref(doc, s);
  if (out?.allOf === undefined || out.properties !== undefined || depth > 5) return out;
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const part of out.allOf) {
    const r = resolve(doc, part, depth + 1);
    Object.assign(properties, r?.properties ?? {});
    required.push(...(r?.required ?? []));
  }
  return Object.keys(properties).length === 0 ? out : { ...out, type: 'object', properties, required };
}

/** Field names a manifest can name: the same rule as the manifest's own. */
const NAMEABLE = /^(?!__proto__$|constructor$|prototype$)[A-Za-z_][A-Za-z0-9_]{0,79}$/;

const json = (c: Record<string, { schema?: Schema }> | undefined) => jsonMedia(c)?.schema as Schema | undefined;
/** The JSON body of a request or response: `application/json`, or the first JSON-like media type (any type, or `application/vnd.x+json`). */
export function jsonMedia(content: unknown): { schema?: unknown } | undefined {
  if (typeof content !== 'object' || content === null) return undefined;
  const c = content as Record<string, { schema?: unknown }>;
  const k = Object.hasOwn(c, 'application/json') ? 'application/json' : Object.keys(c).find((t) => /^application\/json\b|\+json\b|^\*\/\*$/.test(t));
  return k === undefined ? undefined : c[k];
}


const at = (doc: OpenApi, s: Schema | undefined, path: string | undefined): Schema | undefined => {
  let cur = resolve(doc, s);
  for (const k of path === undefined ? [] : path.split('.')) cur = resolve(doc, cur?.properties?.[k]);
  return cur;
};

/** Does the record's schema hold this field key (`address.city`, `zones[].name`)? Unknown when a part is untyped. */
function holdsField(doc: OpenApi, props: Record<string, Schema>, key: string): boolean {
  let cur: Schema | undefined = { type: 'object', properties: props };
  for (const seg of key.split('.')) {
    const list = seg.endsWith('[]');
    const name = list ? seg.slice(0, -2) : seg;
    if (cur?.properties === undefined) return cur !== undefined && (cur.type === undefined || cur.type === 'object');
    if (!Object.hasOwn(cur.properties, name)) return false;
    cur = resolve(doc, cur.properties[name]);
    if (list) {
      if (cur === undefined) return true;
      const t = Array.isArray(cur.type) ? cur.type : [cur.type];
      if (!t.includes('array')) return false;
      cur = resolve(doc, cur.items);
    }
  }
  return true;
}
const headOf = (key: string) => key.split('.')[0]?.replace(/\[\]$/, '') ?? key;

/** The object a read op returns, one record (array items for a list), under `path` when the response wraps it. */
function recordSchema(doc: OpenApi, op: Operation, path?: string): Schema | undefined {
  const ok = Object.entries(op.responses ?? {}).find(([code]) => /^2\d\d$/.test(code))?.[1];
  const s = at(doc, json(deref(doc, ok)?.content), path);
  return s?.type === 'array' ? resolve(doc, s.items) : s;
}

const typeOf = (s: Schema | undefined) => (Array.isArray(s?.type) ? s.type : s?.type === undefined ? [] : [s.type]);

export function checkManifest(manifest: Manifest, openapi: unknown): Finding[] {
  const doc = openapi as OpenApi;
  const ops = operations(doc);
  const out: Finding[] = [];
  const err = (path: string, message: string) => out.push({ level: 'error', path, message });

  const op = (path: string, name: string): Operation | undefined => {
    const o = ops.get(name);
    if (o === undefined) err(path, `${name} is not an operation of the backend (no operationId ${name})`);
    return o;
  };

  for (const [wid, w] of Object.entries(manifest.widgets)) {
    const at = `widgets.${wid}`;
    const source = op(`${at}.source`, w.source.op);
    if (source !== undefined) {
      const names = new Set((source.parameters ?? []).map((p) => p.name));
      for (const p of w.source.params) if (!names.has(p)) err(`${at}.source.params`, `${w.source.op} takes no parameter ${p}`);
      // A list whose records the description leaves untyped lists what its lookup returns.
      const listed = recordSchema(doc, source, w.source.items);
      const looked = listed?.properties === undefined && w.lookup !== undefined ? ops.get(w.lookup.op) : undefined;
      const rec = looked === undefined ? listed : recordSchema(doc, looked, w.lookup?.record);
      const props = rec?.properties;
      if (props === undefined) err(`${at}.source`, `${w.source.op} does not describe the records it returns`);
      else {
        for (const f of Object.keys(w.fields)) if (!holdsField(doc, props, f)) err(`${at}.fields.${f}`, `${w.source.op} does not return ${f} (renamed or removed?)`);
        for (const f of w.withheld) if (!holdsField(doc, props, f)) out.push({ level: 'warning', path: `${at}.withheld`, message: `${f} is withheld but ${w.source.op} no longer returns it` });
        if (!Object.hasOwn(props, w.recordId)) err(`${at}.recordId`, `${w.source.op} does not return ${w.recordId}`);
        // A field inside an object (`address.city`) decides that object: what it does not name is never sent.
        // A field the access rules read (`team_id` is the tenant) is read inside Cordon and never sent.
        const matched = (w.access?.match ?? []).map((m) => m.field);
        for (const f of matched) if (!holdsField(doc, props, f)) err(`${at}.access.match`, `${w.source.op} does not return ${f}, so no record would match`);
        const known = new Set([...Object.keys(w.fields), ...w.withheld, w.recordId, ...matched].map(headOf));
        for (const f of Object.keys(props)) {
          if (known.has(f)) continue;
          // A name no manifest can write is never sent either, so it is a note, not a failure.
          if (!NAMEABLE.test(f)) out.push({ level: 'warning', path: `${at}.fields`, message: `${w.source.op} returns "${f}", a name the manifest can't map; it is never sent` });
          else err(`${at}.fields`, `${w.source.op} returns ${f}, which the manifest neither maps nor withholds: decide who may see it`);
        }
      }
    }
    if (w.lookup !== undefined) op(`${at}.lookup`, w.lookup.op);

    for (const [aid, a] of Object.entries(w.actions)) {
      const aat = `${at}.actions.${aid}`;
      const exec = op(`${aat}.execute`, a.execute.op);
      if (exec !== undefined) {
        const content = exec.requestBody?.content;
        const body = resolve(doc, json(content) ?? (content?.['application/x-www-form-urlencoded']?.schema as Schema | undefined));
        const props = body?.properties ?? {};
        for (const [name, spec] of Object.entries(a.input)) {
          const p = props[name];
          if (p === undefined) err(`${aat}.input.${name}`, `${a.execute.op} does not accept ${name}`);
          else {
            const ps = resolve(doc, p);
            const t = typeOf(ps);
            const ok = spec.type === 'number' ? t.some((x) => x === 'number' || x === 'integer') : spec.type === 'boolean' ? t.includes('boolean') : t.includes('string');
            if (t.length > 0 && !ok) err(`${aat}.input.${name}`, `${a.execute.op} expects ${name} as ${t.join(' or ')}, the manifest sends a ${spec.type === 'choice' ? 'string' : spec.type}`);
            // A choice may only offer values the API takes: an option outside the API's enum would fail at the backend.
            if (spec.type === 'choice' && Array.isArray(ps?.enum)) {
              const takes = new Set(ps.enum.map(String));
              const extra = (spec.options ?? []).filter((o) => !takes.has(o));
              if (extra.length > 0) err(`${aat}.input.${name}`, `${a.execute.op} does not take ${extra.join(', ')} for ${name}`);
            }
          }
        }
        for (const r of body?.required ?? []) if (!Object.hasOwn(a.input, r)) err(`${aat}.input`, `${a.execute.op} requires ${r}, which the action never sends`);
      }
      for (const r of a.rules) if (isDelegate(r)) op(`${aat}.rules.${r.id}`, r.delegate.op);
    }
  }
  return out;
}

type AnySchema = Schema & { example?: unknown; format?: string; default?: unknown };

/** The schema a read operation answers with (its first 2xx JSON response), and its example when it gives one. */
function answerOf(doc: OpenApi, operationId: string): { schema?: Schema; example?: unknown } | undefined {
  const op = operations(doc).get(operationId);
  if (op === undefined) return undefined;
  const ok = Object.entries(op.responses ?? {}).find(([code]) => /^2\d\d$/.test(code))?.[1];
  const media = jsonMedia(deref(doc, ok)?.content) as { schema?: Schema; example?: unknown } | undefined;
  return media === undefined ? undefined : media;
}

/**
 * A stand-in answer for an operation, from its own example or else its response shape: two records for a
 * list, a plain made-up value for each field. The widget check gives it to a page whose call has no sample
 * answer, so the page goes on and shows which fields it reads.
 */
export function sampleAnswer(openapi: unknown, operationId: string): unknown {
  const doc = openapi as OpenApi;
  const a = answerOf(doc, operationId);
  if (a === undefined) return undefined;
  if (a.example !== undefined) return a.example;
  let budget = 400;
  const make = (s0: Schema | undefined, name: string, depth: number, n = 1): unknown => {
    budget -= 1;
    const s = resolve(doc, s0) as AnySchema | undefined;
    if (s === undefined || budget < 0) return null;
    if (s.example !== undefined) return s.example;
    if (s.enum !== undefined && s.enum.length > 0) return s.enum[0];
    const t = typeOf(s);
    if (t.includes('array') || s.items !== undefined) return depth > 4 ? [] : [make(s.items, name, depth + 1, 1), make(s.items, name, depth + 1, 2)];
    if (s.properties !== undefined || t.includes('object')) {
      if (depth > 5) return {};
      return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, make(v, k, depth + 1, n)]));
    }
    if (t.includes('integer') || t.includes('number')) return /id$/i.test(name) ? n : 3;
    if (t.includes('boolean')) return false;
    if (s.format === 'date-time') return '2026-01-15T10:00:00Z';
    if (s.format === 'date') return '2026-01-15';
    if (s.format === 'email') return 'someone@example.com';
    if (s.format === 'uri' || s.format === 'url') return 'https://example.com';
    return /id$/i.test(name) ? String(n) : `Sample ${name} ${String(n)}`;
  };
  return make(a.schema, 'value', 0);
}

/** The schema of one field of what an operation answers (`items` its wrapper, `[]` a list): `pets[].name`. Undefined when the answer has no such field. */
export function answerField(openapi: unknown, operationId: string, key: string): Schema | undefined {
  const doc = openapi as OpenApi;
  let cur = resolve(doc, answerOf(doc, operationId)?.schema);
  for (const seg of key.split('.')) {
    if (cur === undefined) return undefined;
    const list = seg.endsWith('[]');
    const name = list ? seg.slice(0, -2) : seg;
    if (name !== '') {
      if (cur.properties === undefined || !Object.hasOwn(cur.properties, name)) return undefined;
      cur = resolve(doc, cur.properties[name]);
    }
    if (list) {
      if (cur === undefined || !(typeOf(cur).includes('array') || cur.items !== undefined)) return undefined;
      cur = resolve(doc, cur.items);
    }
  }
  return cur;
}

/** The operation a call goes to, by method and path, the most specific path first; the server's base path left off. */
export function operationFor(openapi: unknown, method: string, rawPath: string): { operationId: string; pathParams: number } | undefined {
  const doc = openapi as OpenApi & { servers?: { url?: string }[] };
  let base: string;
  try {
    base = new URL(doc.servers?.[0]?.url ?? '', 'https://x.invalid').pathname.replace(/\/$/, '');
  } catch {
    base = '';
  }
  let path = rawPath.split('?')[0] ?? rawPath;
  if (base !== '' && path.startsWith(`${base}/`)) path = path.slice(base.length);
  let best: { operationId: string; pathParams: number; literal: number } | undefined;
  for (const [p, item] of Object.entries(doc.paths ?? {})) {
    const op = (item as Record<string, { operationId?: unknown } | undefined>)[method.toLowerCase()];
    if (typeof op?.operationId !== 'string') continue;
    const segs = p.split('/');
    const re = new RegExp(`^${segs.map((s) => (/^\{[^}]+\}$/.test(s) ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}/?$`);
    if (!re.test(path)) continue;
    const literal = segs.filter((s) => s !== '' && !s.startsWith('{')).length;
    if (best === undefined || literal > best.literal) best = { operationId: op.operationId, pathParams: segs.filter((s) => s.startsWith('{')).length, literal };
  }
  return best === undefined ? undefined : { operationId: best.operationId, pathParams: best.pathParams };
}
