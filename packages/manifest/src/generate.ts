// A first manifest from the company's own OpenAPI file, so connecting Cordon starts from a working draft
// instead of a blank page. It finds the records the API lists and reads, the actions it takes on one
// record, and the backend decision endpoints, and it picks safe defaults: sensitive-looking fields are
// masked or hidden, nothing reaches the AI model unless it plainly names the record, every action needs
// its own permission, and every action through an AI agent waits for a person's approval. What only the
// company can decide (its role and permission names, its business rules) comes back as a review list.
import { stringify } from 'yaml';
import { checkManifest, jsonMedia, type Finding } from './check';
import { loadManifest } from './index';

type Json = Record<string, unknown>;
interface Schema { allOf?: Schema[]; $ref?: string; type?: string | string[]; items?: Schema; properties?: Record<string, Schema>; required?: string[]; format?: string; enum?: unknown[]; minimum?: number; maximum?: number; exclusiveMinimum?: number | boolean; maxLength?: number; description?: string }
interface Param { name: string; in: string; required?: boolean; schema?: Schema }
interface Op { id: string; method: string; path: string; params: Param[]; summary: string | undefined; body: Schema | undefined; response: Schema | undefined; responseIsArray: boolean; recordKey: string | undefined; within: string | undefined; formOnly: boolean }

export interface ReviewItem {
  /** Where in the draft, e.g. `widgets.invoices.fields.card_last4`. */
  readonly path: string;
  readonly message: string;
}
export interface GeneratedManifest {
  /** The draft, as YAML with a header that says how it was made. */
  readonly yaml: string;
  /** What a person at the company must decide before going live. */
  readonly review: readonly ReviewItem[];
  /** The contract check of the draft against the same OpenAPI file (empty when it passes). */
  readonly check: readonly Finding[];
  /** Operations the draft does not use, with why. */
  readonly skipped: readonly ReviewItem[];
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
/** Field, parameter and input names the manifest takes as the API writes them. */
const PROP = /^(?!__proto__$|constructor$|prototype$)[A-Za-z_][A-Za-z0-9_]{0,79}$/;
const OP = /^[A-Za-z][A-Za-z0-9_./-]{0,119}$/;
/** Query parameters that page or sort a list: Cordon shows the first page, so they are not filters. */
/** A parameter that names the organisation a list belongs to (`teamId`, `org_id`): scoped to the person's own. */
const TENANT_PARAM = /^(tenant|team|org|organization|organisation|workspace|company)(_?id)?$/i;
const PAGING = /^(page|per_?page|page_?size|page_?token|page_?number|limit|offset|cursor|starting_?after|ending_?before|start_?at|max_?results|sort|sort_?by|order|order_?by|direction|fields|expand|include|count|start|size|after|before|first|last|next|prev)$/i;
const WRAPPERS = ['data', 'items', 'results', 'records', 'entries', 'values', 'list', 'objects'];
const obj = (v: unknown): Json | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : undefined);

/** A schema made of `allOf` parts, as one: their properties and required names together (paging fields and a list, say). */
function merged(spec: Json, s: Schema | undefined, depth = 0): Schema | undefined {
  if (s?.allOf === undefined || depth > 5) return s;
  const parts = s.allOf.map((x) => merged(spec, deref(spec, x), depth + 1)).filter((x): x is Schema => x !== undefined);
  const { allOf: _parts, ...rest } = s;
  const type = rest.type ?? (parts.some((x) => x.properties !== undefined) ? 'object' : parts.find((x) => x.type !== undefined)?.type);
  return {
    ...rest,
    ...(type === undefined ? {} : { type }),
    properties: Object.assign({}, ...parts.map((x) => x.properties ?? {}), rest.properties ?? {}) as Record<string, Schema>,
    required: [...new Set([...parts.flatMap((x) => x.required ?? []), ...(rest.required ?? [])])],
  };
}

function deref(spec: Json, v: unknown): Schema | undefined {
  let cur = obj(v);
  for (let i = 0; i < 10 && cur !== undefined && typeof cur.$ref === 'string'; i++) {
    const ref = cur.$ref;
    if (!ref.startsWith('#/')) return undefined;
    let node: unknown = spec;
    // A reference can step through arrays too (`.../allOf/0/properties/...`).
    for (const part of ref.slice(2).split('/')) node = typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    cur = obj(node);
  }
  const out = cur as Schema | undefined;
  if (out?.allOf !== undefined && out.properties === undefined) {
    // One level of allOf, as generated SDK schemas use it: the record is every part's properties together.
    const properties: Record<string, Schema> = {};
    for (const part of out.allOf) Object.assign(properties, deref(spec, part)?.properties ?? {});
    return Object.keys(properties).length === 0 ? out : { ...out, type: 'object', properties };
  }
  return out;
}
const refName = (v: unknown): string | undefined => {
  const r = obj(v)?.$ref;
  return typeof r === 'string' ? r.split('/').pop() : undefined;
};
const typesOf = (s: Schema | undefined) => (Array.isArray(s?.type) ? s.type : s?.type === undefined ? [] : [s.type]);
const isScalar = (s: Schema | undefined) => typesOf(s).some((t) => t === 'string' || t === 'number' || t === 'integer') && !typesOf(s).some((t) => t === 'object' || t === 'array');

/** `createRefund`, `CreditGrant`, `alert-id` → `create_refund`, `credit_grant`, `alert_id`. */
export function snake(s: string): string {
  const out = s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
  return /^[a-z]/.test(out) ? out.slice(0, 60) : `x_${out}`.slice(0, 60);
}
const words = (s: string) => snake(s).split('_').filter((w) => w !== '');
/** `amount_paid` → `Amount paid`; `card_last4` → `Card last4`. */
export function label(s: string): string {
  const w = words(s).join(' ').replace(/\bid\b/g, 'ID').replace(/\bip\b/g, 'IP').replace(/\burl\b/g, 'URL');
  return w.charAt(0).toUpperCase() + w.slice(1);
}
const plural = (s: string) => (/(s|x|ch|sh)$/.test(s) ? `${s}es` : /[^aeiou]y$/.test(s) ? `${s.slice(0, -1)}ies` : `${s}s`);

const MONEY = /(amount|price|total|balance|paid|refund|cost|fee|revenue|credit|spend|mrr|arr)/;
const STATUS = /^(status|state|stage|severity|priority|phase)$/;
const IDENTITY = /^(number|name|title|status|state|severity|priority|customer|subject|stage|type|kind)$/;
export const NEVER = /(password|secret|token|api_key|private_key|hash|^private_|_private_)/;
const MASK = /(email|phone|mobile)/;
const RESTRICT = /(card|last4|iban|account_number|routing_number|ssn|tax_id|tax_number|vat_number|(^|_)notes?$|internal|address|ip_address|source_ip|^ip$|dob|birth|salary|national_id)/;

/** A nested field's label: `shippingZones.edges[].node.name` reads "Shipping zones name". */
export const labelOf = (key: string) => label(key.split('.').map((p) => p.replace(/\[\]$/, '')).filter((p) => !['edges', 'node', 'nodes'].includes(p)).join('_')).slice(0, 120);

/** Nested fields a record holds, a few levels deep and 25 per object at most: each plain value inside it, by its key. */
function innerFields(spec: Json, s: Schema, prefix: string): [string, Schema][] {
  const out: [string, Schema][] = [];
  const walk = (cur: Schema | undefined, key: string, depth: number) => {
    if (cur === undefined || out.length >= 25 || depth > 8) return;
    const t = typesOf(cur);
    if (t.includes('array')) {
      const item = deref(spec, cur.items);
      if (key.endsWith('[]')) return;
      if (isScalar(item)) { out.push([`${key}[]`, item ?? {}]); return; }
      walk(item, `${key}[]`, depth + 1);
      return;
    }
    if (cur.properties === undefined) return;
    for (const [n, raw] of Object.entries(cur.properties)) {
      if (!PROP.test(n) || NEVER.test(snake(n))) continue;
      const v = deref(spec, raw);
      const k = `${key}.${n}`;
      if (isScalar(v)) { if (out.length < 25) out.push([k, v ?? {}]); }
      else walk(v, k, depth + 1);
    }
  };
  walk(s, prefix, 1);
  // A path through two lists is as deep as a field goes: `a[].b[].c` passes, a third list does not.
  return out.filter(([k]) => (k.match(/\[\]/g) ?? []).length <= 2 && k.split('.').length <= 6);
}

export function fieldFor(raw: string, s: Schema, shown?: string): { spec: Json; sensitive: 'mask' | 'hide' | undefined } {
  const name = snake(raw);
  const spec: Json = { label: shown ?? label(raw) };
  const t = typesOf(s);
  if ((t.includes('number') || t.includes('integer')) && MONEY.test(name)) spec.format = 'currency';
  else if (s.format === 'date' || s.format === 'date-time') spec.format = 'date';
  else if (STATUS.test(name) || (s.enum !== undefined && t.includes('string'))) spec.format = 'status';
  let sensitive: 'mask' | 'hide' | undefined;
  if (MASK.test(name)) sensitive = 'mask';
  else if (RESTRICT.test(name)) sensitive = 'hide';
  if (sensitive !== undefined) {
    spec.show = { roles: ['admin'] };
    spec.otherwise = sensitive;
  } else if (IDENTITY.test(name)) spec.toModel = true;
  return { spec, sensitive };
}

function readOps(spec: Json, only: readonly string[]): Op[] {
  const wanted = only.map((t) => t.toLowerCase()).filter((t) => t !== '');
  const out: Op[] = [];
  for (const [path, item] of Object.entries(obj(spec.paths) ?? {})) {
    const pi = obj(item);
    if (pi === undefined) continue;
    const shared = (Array.isArray(pi.parameters) ? pi.parameters : []).map((p) => deref(spec, p) as unknown as Param);
    for (const m of METHODS) {
      const op = obj(pi[m]);
      if (op === undefined || typeof op.operationId !== 'string' || !OP.test(op.operationId)) continue;
      const tags = Array.isArray(op.tags) ? op.tags.filter((t): t is string => typeof t === 'string') : [];
      if (wanted.length > 0 && !wanted.some((t) => path.toLowerCase().includes(t) || op.operationId?.toString().toLowerCase().includes(t) || tags.some((g) => g.toLowerCase() === t))) continue;
      const params = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : []).map((p) => deref(spec, p) as unknown as Param)].filter((p) => typeof p?.name === 'string');
      const bodyContent = obj(obj(deref(spec, op.requestBody) as unknown)?.content);
      const bodyRaw = jsonMedia(bodyContent)?.schema;
      // Some APIs (Stripe's, for one) take form fields only; Cordon sends JSON, so those inputs are not drafted.
      const formOnly = bodyRaw === undefined && obj(bodyContent?.['application/x-www-form-urlencoded']) !== undefined;
      // Cordon sends such a body as form fields, so its fields are drafted like a JSON body's.
      const formRaw = formOnly ? obj(bodyContent?.['application/x-www-form-urlencoded'])?.schema : undefined;
      const ok = Object.entries(obj(op.responses) ?? {}).find(([code]) => /^2\d\d$/.test(code))?.[1];
      const resRaw = jsonMedia(obj(deref(spec, ok) as unknown)?.content)?.schema;
      const res = merged(spec, deref(spec, resRaw));
      let isArray = typesOf(res).includes('array');
      let itemRaw: unknown = isArray ? res?.items : resRaw;
      let within: string | undefined;
      if (!isArray && res?.properties !== undefined) {
        // A list or a record inside a wrapper: `{ "data": [...] }`, `{ "ok": true, "channels": [...] }`, `{ "data": {...} }`.
        const props = Object.entries(res.properties).map(([k, v]) => [k, v, deref(spec, v)] as const);
        const typed = props.filter(([, , v]) => typesOf(v).includes('array') && deref(spec, v?.items)?.properties !== undefined);
        // A list whose items the description leaves untyped (`items: { type: object }`) still is one; its record
        // type is taken from the read of one record at the path below it, further down.
        const arrays = props.filter(([, , v]) => typesOf(v).includes('array') && typesOf(deref(spec, v?.items)).includes('object'));
        const lists = typed.length > 0 ? typed : arrays;
        // A record that holds one list (an owner and its pets) is a record, not an envelope: an envelope has no id.
        const envelope = !Object.hasOwn(res.properties, 'id');
        const list = lists.find(([k]) => WRAPPERS.includes(k)) ?? (lists.length === 1 && envelope ? lists[0] : undefined);
        // One record in an envelope: `{ "data": {...} }`, or `{ "product": {...} }` as Medusa answers, when the
        // envelope has no id of its own.
        const objects = props.filter(([, , v]) => v?.properties !== undefined && !typesOf(v).includes('array'));
        const wrapped = objects.find(([k]) => k === 'data') ?? (objects.length === 1 && envelope ? objects[0] : undefined);
        if (list !== undefined && PROP.test(list[0])) {
          within = list[0];
          isArray = true;
          itemRaw = list[2]?.items;
        } else if (wrapped !== undefined && props.length <= 3) {
          within = wrapped[0];
          itemRaw = wrapped[1];
        }
      }
      const item = deref(spec, itemRaw);
      const recordKey = item?.properties === undefined ? undefined : (refName(itemRaw) ?? Object.keys(item.properties).sort().join(','));
      out.push({ id: op.operationId, method: m, path, params, summary: typeof op.summary === 'string' ? op.summary : undefined, body: merged(spec, deref(spec, bodyRaw ?? formRaw)), response: item, responseIsArray: isArray, recordKey, within, formOnly });
    }
  }
  // A list with untyped records lists what the read below it returns: `/products` and `/products/{id}`.
  for (const [i, o] of out.entries()) {
    if (o.method !== 'get' || !o.responseIsArray || o.recordKey !== undefined) continue;
    const one = out.find((x) => x.method === 'get' && !x.responseIsArray && x.recordKey !== undefined && /^\/\{[^/}]+\}$/.test(x.path.slice(o.path.length)) && x.path.startsWith(o.path));
    if (one !== undefined) out[i] = { ...o, response: one.response, recordKey: one.recordKey };
  }
  return out;
}

const pathParams = (op: Op) => op.params.filter((p) => p.in === 'path');
const isDecision = (op: Op) => {
  const d = op.response?.properties?.decision;
  return op.method === 'get' && Array.isArray(d?.enum) && ['allow', 'approval', 'block'].some((v) => d.enum?.includes(v));
};

export interface GenerateOptions {
  /** Draft only these parts of the API: a path piece, an operationId piece or a tag (any one matches). */
  readonly only?: readonly string[];
}

/** Builds the draft manifest. Throws when the file is not an OpenAPI document. */
export function generateManifest(openapi: unknown, opts: GenerateOptions = {}): GeneratedManifest {
  const spec = obj(openapi);
  if (spec === undefined || obj(spec.paths) === undefined) throw new Error('not an OpenAPI document: no paths');
  const ops = readOps(spec, opts.only ?? []);
  const review: ReviewItem[] = [];
  const skipped: ReviewItem[] = [];
  // Decisions that repeat on every widget and action are gathered into one line each.
  const permissions: string[] = [];
  const restricted: string[] = [];
  const approvedForAgents: string[] = [];
  const neverForAgents: string[] = [];
  /** Widgets with nothing saying which records are the person's. */
  const unscoped: string[] = [];
  const nested: string[] = [];
  const secrets: string[] = [];
  const used = new Set<string>();
  const widgets: Json = {};
  const groups = new Map<string, Op[]>();
  for (const o of ops) if (o.method === 'get' && o.recordKey !== undefined && !isDecision(o)) groups.set(o.recordKey, [...(groups.get(o.recordKey) ?? []), o]);

  for (const [recordKey, reads] of groups) {
    const lists = reads.filter((o) => o.responseIsArray).sort((a, b) => pathParams(a).length - pathParams(b).length);
    // A record read by its id at the end of its path. Records that live under another (an issue under its
    // owner and repository) are read with the list's own path parameters and the id: pair such a list
    // and lookup first, so the widget's actions can reach the record where it lives.
    const readsOne = (o: Op) => !o.responseIsArray && pathParams(o).length >= 1 && o.path.endsWith(`{${pathParams(o).at(-1)?.name ?? ''}}`);
    let list: Op | undefined;
    let lookup: Op | undefined;
    for (const l of lists) {
      const under = new Set(pathParams(l).map((p) => p.name));
      const k = reads.find((o) => readsOne(o) && pathParams(o).length === under.size + 1 && pathParams(o).slice(0, -1).every((p) => under.has(p.name)));
      if (k !== undefined) { list = l; lookup = k; break; }
    }
    if (list === undefined) {
      list = lists[0];
      lookup = reads.find((o) => readsOne(o) && pathParams(o).length === 1);
    }
    const detail = list === undefined ? reads.find((o) => !o.responseIsArray && o !== lookup && pathParams(o).length >= 1) : undefined;
    const source = list ?? detail;
    const record = source?.response;
    if (source === undefined || record?.properties === undefined) {
      for (const o of reads) skipped.push({ path: o.id, message: 'reads one record by id, but nothing lists these records or reads them by another key, so there is no screen to show it on' });
      continue;
    }
    const lastSegment = source.path.split('/').filter((x) => x !== '' && !x.startsWith('{')).pop() ?? 'records';
    const base = snake(recordKey.includes(',') ? lastSegment : recordKey);
    let wid = list === undefined || base.endsWith('s') ? base : plural(base);
    while (Object.hasOwn(widgets, wid)) wid = `${wid}_2`;
    const at = `widgets.${wid}`;
    const props = record.properties;
    const lookupParam = lookup === undefined ? undefined : pathParams(lookup).at(-1)?.name;
    // The field the lookup's id comes from: one named like its path parameter first, then `number` for an
    // `{index}` (issue numbers, as Gitea and GitHub address issues), then the usual names.
    const idField = [lookupParam, lookupParam === 'index' ? 'number' : undefined, 'id', 'uuid', 'key', 'gid', 'slug'].find((k): k is string => k !== undefined && Object.hasOwn(props, k) && isScalar(deref(spec, props[k])))
      ?? Object.keys(props).find((p) => /(^|_)id$|Id$/.test(p) && PROP.test(p) && isScalar(deref(spec, props[p])));
    // Without an id the widget still shows its records, keyed by their first plain field, with no actions.
    const recordId = idField ?? Object.keys(props).find((p) => PROP.test(p) && !NEVER.test(snake(p)) && isScalar(deref(spec, props[p])));
    if (recordId === undefined) { skipped.push({ path: source.id, message: 'returns records with no plain field to tell them apart' }); continue; }

    const params: string[] = [];
    const extra: string[] = [];
    const filters = source.params.filter((x) => x.in === 'path' || (x.in === 'query' && !PAGING.test(x.name)));
    for (const p of [...filters.filter((x) => x.in === 'path' || x.required === true), ...filters.filter((x) => x.in === 'query' && x.required !== true)]) {
      if (!PROP.test(p.name)) review.push({ path: `${at}.source`, message: `${source.id} takes ${p.name}, which a widget parameter cannot be named; add it by hand if people need to filter by it` });
      else if (params.length >= 10) extra.push(p.name);
      else params.push(p.name);
    }
    if (extra.length > 0) review.push({ path: `${at}.source.params`, message: `${source.id} takes ${String(extra.length)} more filters than the 10 a widget takes (${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ', …' : ''}); keep the ones people use` });

    const fields: Json = {};
    const withheld: string[] = [];
    const sensitive: string[] = [];
    for (const [name, raw] of Object.entries(props)) {
      if (name === recordId && idField !== undefined) continue;
      const s = deref(spec, raw) ?? {};
      if (!PROP.test(name)) { review.push({ path: `${at}.fields`, message: `${name} can't be a field name; it stays inside Cordon until you map it` }); continue; }
      if (NEVER.test(snake(name))) { withheld.push(name); secrets.push(`${wid}.${name}`); continue; }
      if (!isScalar(s)) {
        // What the record holds inside (an address, its shipping zones): each plain value inside becomes a field of
        // its own, `address.city`, `zones[].name`, decided like any other. What can't be named stays inside Cordon.
        const inner = innerFields(spec, s, name);
        if (inner.length === 0) { withheld.push(name); nested.push(`${wid}.${name}`); continue; }
        for (const [key, leaf] of inner) {
          const f = fieldFor(key, leaf, labelOf(key));
          fields[key] = f.spec;
          if (f.sensitive !== undefined) sensitive.push(`${key} (${f.sensitive === 'mask' ? 'masked' : 'hidden'})`);
        }
        continue;
      }
      const f = fieldFor(name, s);
      fields[name] = f.spec;
      if (f.sensitive !== undefined) sensitive.push(`${name} (${f.sensitive === 'mask' ? 'masked' : 'hidden'})`);
    }
    restricted.push(...sensitive.map((f) => `${wid}.${f}`));
    if (Object.keys(fields).length === 0) { skipped.push({ path: source.id, message: 'returns no field the widgets can show' }); continue; }

    // Whose records: a parameter that names the organisation is filled with the person's own (and any other refused).
    const scopeParam = params.find((p) => TENANT_PARAM.test(p));
    if (scopeParam === undefined) unscoped.push(wid);
    else review.push({ path: `${at}.access`, message: `Cordon fills ${scopeParam} with the person's own organisation (their tenant) and refuses any other; check that your sign-in's tenant is the value your API takes as ${scopeParam}` });
    const widget: Json = {
      title: label(wid),
      kind: list === undefined ? 'detail' : 'table',
      source: { op: source.id, ...(params.length === 0 ? {} : { params }), ...(source.within === undefined ? {} : { items: source.within }) },
      ...(lookup === undefined ? {} : { lookup: { op: lookup.id, ...(lookup.within === undefined ? {} : { record: lookup.within }) } }),
      ...(recordId === 'id' ? {} : { recordId }),
      ...(withheld.length === 0 ? {} : { withheld }),
      requires: { permission: `${wid}:read` },
      ...(scopeParam === undefined ? {} : { access: { params: { [scopeParam]: 'tenant' } } }),
      fields,
    };
    used.add(source.id);
    if (lookup !== undefined) used.add(lookup.id);
    permissions.push(`${wid}:read`);
    if (idField === undefined) review.push({ path: at, message: `${source.id} returns no id field, so this widget has no actions` });

    // Actions: writes on one record, under the record's own path.
    const recordPath = lookup?.path;
    const actions: Json = {};
    if (recordPath !== undefined && idField !== undefined) {
      const writes = ops.filter((o) => o.method !== 'get' && (o.path === recordPath || o.path.startsWith(`${recordPath}/`)));
      const decisions = ops.filter((o) => isDecision(o) && o.path.startsWith(`${recordPath}/`));
      for (const w of writes) {
        // Name an action by what it does to the record: `/invoices/{id}/finalize` is finalize, a POST or PATCH on
        // the record itself is update, a DELETE is delete. Fall back to the operationId when two would clash.
        // A readable operationId (`createRefund`, `resolveAlert`) names it best; generated ones
        // (`PostInvoicesInvoicePay`, `repos/update`) give way to the path.
        const readable = /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(w.id) && w.id.length <= 32 && !/^(get|post|put|patch|delete)[A-Z]/.test(w.id);
        const tail = w.path.slice(recordPath.length).split('/').filter((x) => x !== '' && !x.startsWith('{'));
        const verb = readable ? snake(w.id) : tail.length > 0 ? snake(tail.join('_')) : w.method === 'delete' ? 'delete' : 'update';
        const aid = Object.hasOwn(actions, verb) ? snake(w.id) : verb;
        const aat = `${at}.actions.${aid}`;
        const input: Json = {};
        const bodyProps = w.body?.properties ?? {};
        const required = new Set(w.body?.required ?? []);
        let unusable: string | undefined;
        for (const [name, raw] of Object.entries(bodyProps)) {
          const s = deref(spec, raw) ?? {};
          const t = typesOf(s);
          const num = t.includes('number') || t.includes('integer');
          const bool = !num && !t.includes('string') && t.includes('boolean');
          if (!PROP.test(name) || !(num || bool || t.includes('string'))) {
            if (required.has(name)) unusable = `requires ${name}, which a button form can't send (${t.join(' or ') || 'unknown type'})`;
            else review.push({ path: `${aat}.input`, message: `${name} is left out: a button form can't send it` });
            continue;
          }
          // A string the API restricts to a short list becomes a picker, which the Action Gate re-checks.
          const options = !num && !bool && Array.isArray(s.enum) && s.enum.length > 0 && s.enum.length <= 50 && s.enum.every((v: unknown) => typeof v === 'string' && v.length >= 1 && v.length <= 120)
            ? [...new Set(s.enum as string[])]
            : undefined;
          const spec2: Json = { type: num ? 'number' : bool ? 'boolean' : options !== undefined ? 'choice' : 'string', label: label(name) };
          if (options !== undefined) spec2.options = options;
          if (!required.has(name)) spec2.required = false;
          const min = typeof s.minimum === 'number' ? s.minimum : typeof s.exclusiveMinimum === 'number' ? s.exclusiveMinimum : undefined;
          if (num && min !== undefined) spec2.min = min;
          if (num && typeof s.maximum === 'number') spec2.max = s.maximum;
          if (!num && !bool && options === undefined && typeof s.maxLength === 'number' && s.maxLength >= 1) spec2.maxLength = Math.min(s.maxLength, 10_000);
          if (num && MONEY.test(snake(name)) && min === undefined) spec2.min = 0.01;
          if (s.enum !== undefined && options === undefined && !bool) review.push({ path: `${aat}.input.${name}`, message: `${name} takes one of ${s.enum.map(String).join(', ')}; people type it, so add a rule if a wrong value matters` });
          input[name] = spec2;
        }
        if (unusable !== undefined) { skipped.push({ path: w.id, message: unusable }); continue; }
        // A DELETE, or a write named for undoing something (`productDelete`, `orderCancel`, `POST /charges/{id}/void`):
        // GraphQL and RPC-style APIs send every write as a POST, so the name is what tells.
        const destructive = w.method === 'delete' || words(w.id).some((x) => /^(delete|remove|destroy|purge|void|cancel)/.test(x));
        const rules: Json[] = [];
        const del = decisions.length === 1 ? decisions[0] : decisions.find((d) => words(d.id).some((x) => x.length > 3 && words(w.id).some((y) => y.startsWith(x.slice(0, 5)) || x.startsWith(y.slice(0, 5)))));
        if (del !== undefined) {
          rules.push({ id: snake(del.id).replace(/_/g, '-'), delegate: { op: del.id }, approvers: ['admin'] });
          used.add(del.id);
          review.push({ path: `${aat}.rules`, message: `Your backend's ${del.id} answers allow, approval or block before each ${label(w.id)}. Check that it belongs to this action` });
        }
        const money = Object.keys(input).find((k) => MONEY.test(snake(k)) && (input[k] as Json).type === 'number');
        if (money !== undefined) {
          const cap = Object.keys(fields).find((f) => /(refundable|remaining|available|balance|outstanding|due)/.test(snake(f)));
          review.push({ path: `${aat}.rules`, message: `Set a limit on ${money}${cap === undefined ? '' : ` (for example, no more than record.${cap})`} and an amount above which a manager approves` });
        }
        actions[aid] = {
          label: w.summary !== undefined && w.summary.length <= 40 ? w.summary : label(aid),
          execute: { op: w.id },
          requires: { permission: `${wid}:${aid}`.slice(0, 100) },
          ...(Object.keys(input).length === 0 ? {} : { input }),
          ...(rules.length === 0 ? {} : { rules }),
          default: destructive ? 'approval' : 'allow',
          agents: destructive ? 'never' : 'approval',
          approvers: ['admin'],
        };
        used.add(w.id);
        permissions.push(`${wid}:${aid}`.slice(0, 100));
        (destructive ? neverForAgents : approvedForAgents).push(`${wid}.${aid}`);
      }
      for (const d of decisions) if (!used.has(d.id)) review.push({ path: d.id, message: 'looks like a decision endpoint, but no action clearly matches it; attach it to one as a delegate rule' });
    }
    if (Object.keys(actions).length > 0) widget.actions = actions;
    widgets[wid] = widget;
  }

  for (const o of ops) {
    if (used.has(o.id) || skipped.some((s) => s.path === o.id)) continue;
    skipped.push({ path: o.id, message: o.method === 'get' ? (o.recordKey === undefined ? 'does not describe the records it returns' : 'another read of records already shown') : 'is not an action on one record (it is not under a record\'s own path)' });
  }

  const some = (xs: readonly string[]) => (xs.length <= 6 ? xs.join(', ') : `${xs.slice(0, 6).join(', ')} and ${String(xs.length - 6)} more`);
  const summary: ReviewItem[] = [];
  if (permissions.length > 0) summary.push({ path: 'requires.permission', message: `Rename the ${String(permissions.length)} drafted permissions (${some(permissions)}) to the ones your API already grants. Until you do, nobody sees those widgets and buttons` });
  if (restricted.length > 0) summary.push({ path: 'fields.show', message: `Only the role "admin" sees ${String(restricted.length)} sensitive-looking fields (${some(restricted)}). Replace "admin" with your own role names, or loosen it` });
  if (approvedForAgents.length > 0) summary.push({ path: 'actions.agents', message: `Through an AI agent, ${String(approvedForAgents.length)} actions wait for an approval by "admin" (${some(approvedForAgents)}). Name your approver role, and loosen the ones you trust` });
  if (neverForAgents.length > 0) summary.push({ path: 'actions.agents', message: `${String(neverForAgents.length)} deletes are never offered to AI agents and need an approval (${some(neverForAgents)})` });
  if (unscoped.length > 0) summary.push({ path: 'access', message: `Say which records each person may reach in ${String(unscoped.length)} widgets (${some(unscoped)}). Behind a service key or client credentials your API returns every customer's records, so Cordon refuses to start until each has access (params, match or permission), or access.enforcedBy: backend where your API checks the person itself` });
  if (secrets.length > 0) summary.push({ path: 'withheld', message: `${String(secrets.length)} fields look like secrets and are never sent (${some(secrets)})` });
  if (nested.length > 0) summary.push({ path: 'withheld', message: `${String(nested.length)} fields hold nested data the widgets don't show, so they stay inside Cordon (${some(nested)})` });
  review.unshift(...summary);

  const doc = { version: 1, approvals: { ttlSeconds: 86_400 }, widgets };
  const header = [
    '# Draft manifest generated from your OpenAPI file by `pnpm manifest:generate`.',
    '# It is safe as it stands: sensitive-looking fields are masked or hidden, only fields that name a record reach',
    '# the AI model, each action needs its own permission, and agents need a person\'s approval for every action.',
    `# Before going live, decide the ${String(review.length)} item(s) the generator listed.`,
    '',
  ].join('\n');
  const yaml = header + stringify(doc, { lineWidth: 0 });
  const check = Object.keys(widgets).length === 0 ? [] : checkManifest(loadManifest(yaml), spec);
  return { yaml, review, check, skipped };
}
