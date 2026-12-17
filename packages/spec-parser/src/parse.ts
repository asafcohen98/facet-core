// OpenAPI 3.x document → ApiModel. Pure and deterministic: same document, same model.
import { flattenFields, humanize, singularize, toField } from './fields';
import { SchemaResolver, type Schema } from './schema';
import {
  HTTP_METHODS,
  type Action,
  type ApiModel,
  type Field,
  type HttpMethod,
  type ListOperation,
  type Operation,
  type Pagination,
  type Param,
  type Resource,
} from './types';

export class SpecError extends Error {
  override readonly name = 'SpecError';
}

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Verbs that change something in a way that is hard to undo or cuts someone off (CLAUDE.md, principle 3, plus synonyms). */
export const DESTRUCTIVE_VERBS: ReadonlySet<string> = new Set([
  'isolate', 'delete', 'disable', 'revoke', 'wipe', 'quarantine',
  'remove', 'purge', 'destroy', 'terminate', 'kill', 'contain', 'lock', 'ban', 'block', 'logout', 'deactivate',
  'erase', 'drop', 'clear', 'uninstall', 'shutdown',
]);

const CURSOR_PARAMS = ['cursor', 'after', 'page_token', 'pageToken', 'next_token', 'nextToken', 'starting_after', 'continuation', 'continuationToken'];
const OFFSET_PARAMS = ['offset', 'first', 'skip', 'start', 'from'];
const LIMIT_PARAMS = ['limit', 'max', 'per_page', 'perPage', 'page_size', 'pageSize', 'size', 'count', 'top'];
const PAGE_PARAMS = ['page', 'page_number', 'pageNumber'];
const ENVELOPE_KEYS = ['data', 'items', 'results', 'affected_items', 'records', 'content', 'hits', 'entries', 'values', 'list', 'rows', 'nodes', 'objects'];
const SINGLE_WRAPPER_KEYS = ['data', 'item', 'result', 'record'];

interface RawOp {
  method: HttpMethod;
  path: string;
  segments: string[];
  op: Raw;
  params: Param[];
  response?: Schema;
  body?: Schema;
  bodyRequired: boolean;
}

const isParamSeg = (s: string): boolean => /^\{[^}]+\}$/.test(s);
const paramName = (s: string): string => s.slice(1, -1);
const staticSegs = (segs: readonly string[]): string[] => segs.filter((s) => !isParamSeg(s));
const pathOf = (segs: readonly string[]): string => `/${segs.join('/')}`;

export function parseSpec(doc: unknown): ApiModel {
  if (!isObj(doc)) throw new SpecError('Not an OpenAPI document: expected a JSON object.');
  if (str(doc['swagger']) !== undefined) {
    throw new SpecError(`Swagger ${String(doc['swagger'])} is not supported; convert it to OpenAPI 3.x first.`);
  }
  const version = str(doc['openapi']);
  if (version === undefined || !/^3\.\d+/.test(version)) {
    throw new SpecError(`Unsupported or missing "openapi" version: ${String(doc['openapi'])}. Facet reads OpenAPI 3.0 and 3.1.`);
  }
  const paths = doc['paths'];
  if (!isObj(paths)) throw new SpecError('The document has no "paths" object.');

  const resolver = new SchemaResolver(doc);
  const ops = collectOperations(paths, resolver);
  const usedIds = new Map<string, number>();
  const opId = (o: RawOp): string => {
    const base = str(o.op['operationId']) ?? `${o.method}${o.segments.map((s) => humanize(isParamSeg(s) ? `by ${paramName(s)}` : s).replace(/\s+/g, '')).join('')}`;
    const n = (usedIds.get(base) ?? 0) + 1;
    usedIds.set(base, n);
    return n === 1 ? base : `${base}_${String(n)}`;
  };

  // Pass 1: lists and details define collections.
  interface Builder {
    key: string; // collection path
    segments: string[];
    list?: ListOperation;
    listItem?: Schema;
    detail?: Operation & { idParam: string };
    detailSchema?: Schema;
    read?: Operation;
    readSchema?: Schema;
    actions: Action[];
    kind: 'collection' | 'singleton';
  }
  const builders = new Map<string, Builder>();
  const builder = (segments: string[], kind: Builder['kind']): Builder => {
    const key = pathOf(segments);
    let b = builders.get(key);
    if (b === undefined) {
      b = { key, segments, actions: [], kind };
      builders.set(key, b);
    } else if (kind === 'collection') {
      b.kind = 'collection';
    }
    return b;
  };

  const ids = new Map<RawOp, string>();
  for (const o of ops) ids.set(o, opId(o));
  const base = (o: RawOp): Operation => ({
    operationId: ids.get(o) ?? '',
    method: o.method,
    path: o.path,
    ...(str(o.op['summary']) === undefined ? {} : { summary: (str(o.op['summary']) as string).trim() }),
    ...(str(o.op['description']) === undefined ? {} : { description: str(o.op['description']) as string }),
    params: o.params,
    tags: Array.isArray(o.op['tags']) ? o.op['tags'].filter((t): t is string => typeof t === 'string') : [],
    deprecated: o.op['deprecated'] === true,
  });

  const singletonReads: RawOp[] = [];
  for (const o of ops.filter((x) => x.method === 'get')) {
    const last = o.segments[o.segments.length - 1];
    if (last === undefined) continue; // GET / (API info): not a resource
    if (isParamSeg(last)) {
      const b = builder(o.segments.slice(0, -1), 'collection');
      if (b.detail === undefined) {
        b.detail = { ...base(o), idParam: paramName(last) };
        if (o.response !== undefined) b.detailSchema = unwrapSingle(o.response);
      }
      continue;
    }
    const list = o.response === undefined ? undefined : findItems(o.response);
    if (list !== undefined) {
      const b = builder(o.segments, 'collection');
      if (b.list === undefined) {
        b.list = { ...base(o), itemsPath: list.path, pagination: pagination(o.params) };
        b.listItem = list.item;
      }
    } else {
      singletonReads.push(o);
    }
  }
  for (const o of singletonReads) {
    const b = builders.get(pathOf(o.segments));
    if (b !== undefined && b.kind === 'collection') continue;
    const s = builder(o.segments, 'singleton');
    if (s.read === undefined) {
      s.read = base(o);
      if (o.response !== undefined) s.readSchema = unwrapSingle(o.response);
    }
  }

  const collections = (): Builder[] => [...builders.values()].filter((b) => b.kind === 'collection');

  // Pass 2: writes become actions on the nearest collection.
  for (const o of ops.filter((x) => x.method !== 'get')) {
    const target = attach(o.segments, collections());
    const b = target?.builder ?? builder(orphanSegments(o.segments), 'collection');
    const rest = target?.rest ?? o.segments.slice(b.segments.length);
    const restStatic = staticSegs(rest);
    const scope: Action['scope'] = rest.length > 0 && rest[0] !== undefined && isParamSeg(rest[0]) ? 'item' : 'collection';
    const verb = restStatic.length > 0 ? restStatic.join(' ') : methodVerb(o.method, scope);
    const resourceSingular = singularize(humanize(staticSegs(b.segments).pop() ?? 'item')).toLowerCase();
    const summary = str(o.op['summary'])?.trim();
    const words = new Set([
      ...humanize(verb).toLowerCase().split(' '),
      ...humanize(str(o.op['operationId']) ?? '').toLowerCase().split(' '),
      ...(summary === undefined ? [] : [summary.split(/\s+/)[0]?.toLowerCase() ?? '']),
    ]);
    const destructive = o.method === 'delete' || [...words].some((w) => DESTRUCTIVE_VERBS.has(w));
    const crud = ['create', 'update', 'delete'].includes(verb);
    const fallback = crud || !humanize(verb).includes(' ') ? `${humanize(verb)} ${resourceSingular}` : humanize(verb);
    const short = summary === undefined ? undefined : firstSentence(summary);
    const label = short !== undefined && short.length > 0 && short.length <= 48 ? short : fallback;
    b.actions.push({
      ...base(o),
      verb,
      label,
      scope,
      destructive,
      policy: destructive ? 'approval' : 'block',
      policyReason: destructive
        ? `Destructive (${o.method === 'delete' ? 'DELETE' : [...words].filter((w) => DESTRUCTIVE_VERBS.has(w)).join(', ')}): defaults to approval.`
        : 'Write action: blocked until a policy allows it (deny by default).',
      body: o.body === undefined ? [] : bodyFields(o.body),
      bodyRequired: o.bodyRequired,
    });
  }

  // Assemble resources.
  const resources: Resource[] = [];
  for (const b of [...builders.values()].sort((x, y) => x.key.localeCompare(y.key))) {
    const statics = staticSegs(b.segments);
    const lastStatic = statics[statics.length - 1] ?? 'root';
    const itemSchema = b.detailSchema ?? b.listItem ?? b.readSchema;
    const fields = itemSchema === undefined ? [] : itemFields(itemSchema);
    const idField = pickIdField(fields, b.detail?.idParam);
    const plural = humanize(lastStatic);
    const description = itemSchema?.description ?? b.list?.summary ?? b.read?.summary;
    resources.push({
      id: statics.join('.') || 'root',
      label: plural,
      singular: b.kind === 'singleton' ? plural : singularize(plural),
      kind: b.kind,
      path: b.key,
      scopeParams: b.segments.filter(isParamSeg).map(paramName),
      ...(b.list === undefined ? {} : { list: b.list }),
      ...(b.detail === undefined ? {} : { detail: b.detail }),
      ...(b.read === undefined ? {} : { read: b.read }),
      fields,
      ...(b.listItem === undefined ? {} : { listFields: itemFields(b.listItem) }),
      ...(idField === undefined ? {} : { idField }),
      actions: b.actions.sort((x, y) => x.path.localeCompare(y.path) || x.method.localeCompare(y.method)),
      ...(description === undefined ? {} : { description }),
    });
  }
  const labelled = disambiguateLabels(resources);

  const reads = ops.filter((o) => o.method === 'get').length;
  const info = isObj(doc['info']) ? doc['info'] : {};
  return {
    title: str(info['title']) ?? 'Untitled API',
    version: str(info['version']) ?? '',
    openapi: version,
    ...(str(info['description']) === undefined ? {} : { description: str(info['description']) as string }),
    resources: labelled,
    warnings: resolver.warnings,
    stats: {
      operations: ops.length,
      reads,
      writes: ops.length - reads,
      resources: labelled.length,
      collections: labelled.filter((r) => r.kind === 'collection').length,
      actions: labelled.reduce((n, r) => n + r.actions.length, 0),
    },
  };
}

function collectOperations(paths: Raw, resolver: SchemaResolver): RawOp[] {
  const out: RawOp[] = [];
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = resolver.deref(rawItem);
    if (!isObj(item)) continue;
    const segments = path.split('/').filter((s) => s.length > 0);
    const shared = Array.isArray(item['parameters']) ? item['parameters'] : [];
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isObj(op)) continue;
      const own = Array.isArray(op['parameters']) ? op['parameters'] : [];
      const byKey = new Map<string, Param>();
      for (const p of [...shared, ...own]) {
        const param = toParam(resolver.deref(p), resolver);
        if (param !== undefined) byKey.set(`${param.in}:${param.name}`, param);
      }
      const body = requestBody(op, resolver);
      const resp = successResponse(op, resolver);
      out.push({
        method,
        path,
        segments,
        op,
        params: [...byKey.values()],
        ...(resp === undefined ? {} : { response: resp }),
        ...(body.schema === undefined ? {} : { body: body.schema }),
        bodyRequired: body.required,
      });
    }
  }
  return out;
}

function toParam(raw: unknown, resolver: SchemaResolver): Param | undefined {
  if (!isObj(raw)) return undefined;
  const name = str(raw['name']);
  const where = str(raw['in']);
  if (name === undefined || (where !== 'path' && where !== 'query' && where !== 'header' && where !== 'cookie')) return undefined;
  const schema = resolver.schema(raw['schema']);
  const withDescription = str(raw['description']) === undefined || schema.description !== undefined ? schema : { ...schema, description: str(raw['description']) as string };
  const required = where === 'path' || raw['required'] === true;
  return { name, in: where, required, field: toField(name, withDescription, required) };
}

function jsonContent(content: unknown): unknown {
  if (!isObj(content)) return undefined;
  const key = Object.keys(content).find((k) => k === 'application/json') ?? Object.keys(content).find((k) => /[/+]json\b/.test(k));
  const media = key === undefined ? undefined : content[key];
  return isObj(media) ? media['schema'] : undefined;
}

function requestBody(op: Raw, resolver: SchemaResolver): { schema?: Schema; required: boolean } {
  const body = resolver.deref(op['requestBody']);
  if (!isObj(body)) return { required: false };
  const raw = jsonContent(body['content']);
  if (raw === undefined) {
    // Multipart and form bodies: describe their fields too (DefectDojo imports are multipart).
    const content = body['content'];
    const form = isObj(content) ? Object.entries(content).find(([k]) => k.startsWith('multipart/') || k === 'application/x-www-form-urlencoded') : undefined;
    if (form === undefined || !isObj(form[1])) return { required: body['required'] === true };
    return { schema: resolver.schema(form[1]['schema']), required: body['required'] === true };
  }
  return { schema: resolver.schema(raw), required: body['required'] === true };
}

function successResponse(op: Raw, resolver: SchemaResolver): Schema | undefined {
  const responses = op['responses'];
  if (!isObj(responses)) return undefined;
  const code = ['200', '201', '202', '203', '206', '2XX', '2xx', 'default'].find((c) => responses[c] !== undefined);
  if (code === undefined) return undefined;
  const resp = resolver.deref(responses[code]);
  if (!isObj(resp)) return undefined;
  const raw = jsonContent(resp['content']);
  return raw === undefined ? undefined : resolver.schema(raw);
}

const isRecordSchema = (s: Schema | undefined): s is Schema =>
  s !== undefined && (s.type === 'object' || s.properties !== undefined) && !s.circular;

/** Finds the array of records in a list response: root array, or an envelope up to two levels deep. */
export function findItems(s: Schema): { path: string[]; item: Schema } | undefined {
  if (s.type === 'array') return isRecordSchema(s.items) ? { path: [], item: s.items } : undefined;
  if (s.properties === undefined) return undefined;
  const search = (schema: Schema, prefix: string[], depth: number): { path: string[]; item: Schema } | undefined => {
    const props = schema.properties ?? {};
    const keys = Object.keys(props).sort((a, b) => rank(a) - rank(b));
    for (const k of keys) {
      const p = props[k];
      if (p?.type === 'array' && isRecordSchema(p.items) && rank(k) < ENVELOPE_KEYS.length) return { path: [...prefix, k], item: p.items };
    }
    if (depth > 1) {
      for (const k of keys) {
        const p = props[k];
        if (p !== undefined && p.properties !== undefined && rank(k) < ENVELOPE_KEYS.length) {
          const found = search(p, [...prefix, k], depth - 1);
          if (found !== undefined) return found;
        }
      }
    }
    return undefined;
  };
  return search(s, [], 2);
}

const rank = (k: string): number => {
  const i = ENVELOPE_KEYS.indexOf(k);
  return i === -1 ? ENVELOPE_KEYS.length : i;
};

/** `{data: {...record}}` → the record, when the wrapper holds nothing else of substance. */
function unwrapSingle(s: Schema): Schema {
  const props = s.properties;
  if (props === undefined) return s;
  const keys = Object.keys(props);
  const wrapper = keys.find((k) => SINGLE_WRAPPER_KEYS.includes(k) && isRecordSchema(props[k]));
  if (wrapper !== undefined && keys.length <= 3) {
    const inner = props[wrapper];
    if (inner !== undefined) return inner;
  }
  return s;
}

function pagination(params: readonly Param[]): Pagination {
  const q = params.filter((p) => p.in === 'query').map((p) => p.name);
  const find = (names: readonly string[]): string | undefined => names.find((n) => q.includes(n));
  const limit = find(LIMIT_PARAMS);
  const withLimit = limit === undefined ? {} : { limitParam: limit };
  const cursor = find(CURSOR_PARAMS);
  if (cursor !== undefined) return { style: 'cursor', cursorParam: cursor, ...withLimit };
  const offset = find(OFFSET_PARAMS);
  if (offset !== undefined) return { style: 'offset', offsetParam: offset, ...withLimit };
  const page = find(PAGE_PARAMS);
  if (page !== undefined) return { style: 'page', pageParam: page, ...(limit === undefined ? {} : { sizeParam: limit }) };
  return { style: 'none' };
}

/**
 * The summary's first sentence. Some generators concatenate summary and description without a
 * period ("Create a new user Username must be unique."); cut where a capitalised word follows a
 * lower-case one, from the third word on. Acronyms (all caps) do not count.
 */
export function firstSentence(summary: string): string {
  const sentence = (summary.split(/(?<=[.!?])\s+/)[0] ?? summary).replace(/[.!?]+$/, '').trim();
  const words = sentence.split(/\s+/);
  for (let i = 2; i < words.length; i++) {
    const w = words[i] ?? '';
    const prev = words[i - 1] ?? '';
    if (/^[A-Z][a-z]/.test(w) && /^[a-z]+$/.test(prev) && words.length - i >= 2) return words.slice(0, i).join(' ');
  }
  return sentence;
}

function methodVerb(method: HttpMethod, scope: Action['scope']): string {
  switch (method) {
    case 'post':
      return scope === 'item' ? 'update' : 'create';
    case 'put':
    case 'patch':
      return 'update';
    case 'delete':
      return 'delete';
    default:
      return method;
  }
}

/** The nearest known collection above a write path, and the segments after it. */
function attach<B extends { segments: string[] }>(segments: readonly string[], known: readonly B[]): { builder: B; rest: string[] } | undefined {
  let best: B | undefined;
  for (const b of known) {
    if (b.segments.length > segments.length) continue;
    if (!b.segments.every((s, i) => s === segments[i])) continue;
    if (best === undefined || b.segments.length > best.segments.length) best = b;
  }
  return best === undefined ? undefined : { builder: best, rest: segments.slice(best.segments.length) };
}

/** A write with no readable collection above it gets its own collection: its path minus a trailing id. */
function orphanSegments(segments: readonly string[]): string[] {
  const last = segments[segments.length - 1];
  const prev = segments[segments.length - 2];
  if (last !== undefined && isParamSeg(last)) return segments.slice(0, -1);
  // `/jobs/{id}/cancel`: the verb acts on a job, so the collection is `/jobs`.
  if (prev !== undefined && isParamSeg(prev)) return segments.slice(0, -2);
  return [...segments];
}

function itemFields(s: Schema): Field[] {
  return flattenFields(s, { depth: 2 });
}

function bodyFields(s: Schema): Field[] {
  if (s.type === 'array' && s.items !== undefined) return bodyFields(s.items);
  return flattenFields(s, { depth: 1 }).filter((f) => !f.path.includes('.'));
}

function pickIdField(fields: readonly Field[], idParam: string | undefined): string | undefined {
  const paths = fields.map((f) => f.path);
  if (idParam !== undefined) {
    if (paths.includes(idParam)) return idParam;
    const camel = idParam.replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase());
    if (paths.includes(camel)) return camel;
    // `{user-id}`, `{agent_id}`, `{hostId}` usually mean the record's own `id`.
    if (/(^|[-_])id$|Id$/.test(idParam) && paths.includes('id')) return 'id';
  }
  if (paths.includes('id')) return 'id';
  return fields.find((f) => f.kind === 'id' && !f.path.includes('.'))?.path;
}

/**
 * Makes ids and labels unique. Ids: a second resource with the same static path gets the name of
 * the parameter that tells them apart (`localization.by-locale`). Labels: "Config" twice becomes
 * "Authentication config" and "Client config", adding parent segments until each is unique.
 */
function disambiguateLabels(resources: readonly Resource[]): Resource[] {
  const seenIds = new Map<string, number>();
  const withIds = resources.map((r) => {
    const n = (seenIds.get(r.id) ?? 0) + 1;
    seenIds.set(r.id, n);
    if (n === 1) return r;
    const lastParam = r.path.split('/').filter(isParamSeg).map(paramName).pop() ?? String(n);
    return { ...r, id: `${r.id}.by-${lastParam}` };
  });

  const parentsOf = (r: Resource): string[] =>
    r.id
      .split('.')
      .slice(0, -1)
      .filter((p) => !/^(api|v\d+(\.\d+)?|admin|rest|public)$/i.test(p) && !p.startsWith('by-'))
      .map((p) => singularize(humanize(p)));
  const labelAt = (r: Resource, depth: number): { label: string; singular: string } => {
    // Lower-case every word after the first, except acronyms ("Client protocol mapper", "Client IP").
    const lower = (s: string): string => (/^[A-Z]{2,}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
    const prefix = parentsOf(r)
      .slice(-depth)
      .map((p, i) => (i === 0 ? p : lower(p)))
      .join(' ');
    if (depth === 0 || prefix === '') return { label: r.label, singular: r.singular };
    return { label: `${prefix} ${lower(r.label)}`, singular: `${prefix} ${lower(r.singular)}` };
  };

  const depth = new Map<Resource, number>(withIds.map((r) => [r, 0]));
  for (let round = 0; round < 6; round++) {
    const groups = new Map<string, Resource[]>();
    for (const r of withIds) {
      const l = labelAt(r, depth.get(r) ?? 0).label;
      groups.set(l, [...(groups.get(l) ?? []), r]);
    }
    let changed = false;
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const r of group) {
        const d = depth.get(r) ?? 0;
        if (d < parentsOf(r).length) {
          depth.set(r, d + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return withIds.map((r) => ({ ...r, ...labelAt(r, depth.get(r) ?? 0), actions: disambiguateActions(r.actions) }));
}

/**
 * Two buttons on one element must never share a label (principle 4: the text says what the call does).
 * Every rule reads the operation itself: PUT vs PATCH become "Replace" vs "Update"; any other clash
 * gets the path segment that tells the calls apart, then the method as a last resort.
 */
export function disambiguateActions(actions: readonly Action[]): Action[] {
  const key = (a: Action): string => `${a.scope}|${a.label.toLowerCase()}`;
  const count = (list: readonly Action[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const a of list) m.set(key(a), (m.get(key(a)) ?? 0) + 1);
    return m;
  };
  let out = [...actions];
  let clashes = count(out);
  out = out.map((a) => {
    if ((clashes.get(key(a)) ?? 0) < 2 || a.method !== 'put' || !/^(update|edit|modify)\s/i.test(a.label)) return a;
    const siblingPatch = out.some((b) => b !== a && b.method === 'patch' && key(b) === key(a));
    if (!siblingPatch) return a;
    return { ...a, label: `Replace ${a.label.replace(/^(update|edit|modify)\s+/i, '')}` };
  });
  // Path segments, only for a clash they fully separate.
  const segOf = (a: Action): string | undefined => {
    const seg = staticSegs(a.path.split('/').filter(Boolean)).pop();
    return seg === undefined ? undefined : humanize(seg).toLowerCase();
  };
  const groups = new Map<string, Action[]>();
  for (const a of out) groups.set(key(a), [...(groups.get(key(a)) ?? []), a]);
  out = out.map((a) => {
    const group = groups.get(key(a)) ?? [];
    if (group.length < 2) return a;
    const segs = group.map(segOf);
    if (segs.some((x) => x === undefined) || new Set(segs).size !== segs.length) return a;
    return { ...a, label: `${a.label} (${segOf(a) ?? ''})` };
  });
  clashes = count(out);
  return out.map((a) => ((clashes.get(key(a)) ?? 0) < 2 ? a : { ...a, label: `${a.label} (${a.method.toUpperCase()})` }));
}
