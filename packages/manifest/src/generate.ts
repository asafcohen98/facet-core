// A first manifest from the company's own OpenAPI file, so connecting Cordon starts from a working draft
// instead of a blank page. It finds the records the API lists and reads, the actions it takes on one
// record, and the backend decision endpoints, and it picks safe defaults: sensitive-looking fields are
// masked or hidden, nothing reaches the AI model unless it plainly names the record, every action needs
// its own permission, and every action through an AI agent waits for a person's approval. What only the
// company can decide (its role and permission names, its business rules) comes back as a review list.
import { stringify } from 'yaml';
import { checkManifest, type Finding } from './check';
import { loadManifest } from './index';

type Json = Record<string, unknown>;
interface Schema { $ref?: string; type?: string | string[]; items?: Schema; properties?: Record<string, Schema>; required?: string[]; format?: string; enum?: unknown[]; minimum?: number; maximum?: number; exclusiveMinimum?: number | boolean; maxLength?: number; description?: string }
interface Param { name: string; in: string; required?: boolean; schema?: Schema }
interface Op { id: string; method: string; path: string; params: Param[]; summary: string | undefined; body: Schema | undefined; response: Schema | undefined; responseIsArray: boolean; recordKey: string | undefined }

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
const KEY = /^[a-z][a-z0-9_]{0,59}$/;
const obj = (v: unknown): Json | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : undefined);

function deref(spec: Json, v: unknown): Schema | undefined {
  let cur = obj(v);
  for (let i = 0; i < 10 && cur !== undefined && typeof cur.$ref === 'string'; i++) {
    const ref = cur.$ref;
    if (!ref.startsWith('#/')) return undefined;
    let node: unknown = spec;
    for (const part of ref.slice(2).split('/')) node = obj(node)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    cur = obj(node);
  }
  return cur as Schema | undefined;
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
const NEVER = /(password|secret|token|api_key|private_key|hash)/;
const MASK = /(email|phone|mobile)/;
const RESTRICT = /(card|last4|iban|account_number|routing|ssn|tax|note|internal|address|ip_address|source_ip|^ip$|dob|birth|salary|national_id)/;

function fieldFor(name: string, s: Schema): { spec: Json; sensitive: 'mask' | 'hide' | undefined } {
  const spec: Json = { label: label(name) };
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

function readOps(spec: Json): Op[] {
  const out: Op[] = [];
  for (const [path, item] of Object.entries(obj(spec.paths) ?? {})) {
    const pi = obj(item);
    if (pi === undefined) continue;
    const shared = (Array.isArray(pi.parameters) ? pi.parameters : []).map((p) => deref(spec, p) as unknown as Param);
    for (const m of METHODS) {
      const op = obj(pi[m]);
      if (op === undefined || typeof op.operationId !== 'string') continue;
      const params = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : []).map((p) => deref(spec, p) as unknown as Param)].filter((p) => typeof p?.name === 'string');
      const bodyRaw = obj(obj(obj(deref(spec, op.requestBody) as unknown)?.content)?.['application/json'])?.schema;
      const ok = Object.entries(obj(op.responses) ?? {}).find(([code]) => /^2\d\d$/.test(code))?.[1];
      const resRaw = obj(obj(obj(deref(spec, ok) as unknown)?.content)?.['application/json'])?.schema;
      const res = deref(spec, resRaw);
      const isArray = typesOf(res).includes('array');
      const itemRaw = isArray ? res?.items : resRaw;
      const item = deref(spec, itemRaw);
      const recordKey = item?.properties === undefined ? undefined : (refName(itemRaw) ?? Object.keys(item.properties).sort().join(','));
      out.push({ id: op.operationId, method: m, path, params, summary: typeof op.summary === 'string' ? op.summary : undefined, body: deref(spec, bodyRaw), response: item, responseIsArray: isArray, recordKey });
    }
  }
  return out;
}

const pathParams = (op: Op) => op.params.filter((p) => p.in === 'path');
const isDecision = (op: Op) => {
  const d = op.response?.properties?.decision;
  return op.method === 'get' && Array.isArray(d?.enum) && ['allow', 'approval', 'block'].some((v) => d.enum?.includes(v));
};

/** Builds the draft manifest. Throws when the file is not an OpenAPI document. */
export function generateManifest(openapi: unknown): GeneratedManifest {
  const spec = obj(openapi);
  if (spec === undefined || obj(spec.paths) === undefined) throw new Error('not an OpenAPI document: no paths');
  const ops = readOps(spec);
  const review: ReviewItem[] = [];
  const skipped: ReviewItem[] = [];
  const used = new Set<string>();
  const widgets: Json = {};
  const groups = new Map<string, Op[]>();
  for (const o of ops) if (o.method === 'get' && o.recordKey !== undefined && !isDecision(o)) groups.set(o.recordKey, [...(groups.get(o.recordKey) ?? []), o]);

  for (const [recordKey, reads] of groups) {
    const list = reads.filter((o) => o.responseIsArray).sort((a, b) => pathParams(a).length - pathParams(b).length)[0];
    const lookup = reads.find((o) => !o.responseIsArray && pathParams(o).length === 1 && o.path.endsWith(`{${pathParams(o)[0]?.name ?? ''}}`));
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
    const recordId = Object.hasOwn(props, 'id') ? 'id' : lookup !== undefined && Object.hasOwn(props, pathParams(lookup)[0]?.name ?? '') ? (pathParams(lookup)[0]?.name ?? 'id') : Object.keys(props).find((p) => /(^|_)id$/.test(p) && KEY.test(p));

    const params: string[] = [];
    for (const p of source.params.filter((x) => x.in === 'query' || x.in === 'path')) {
      if (KEY.test(p.name)) params.push(p.name);
      else review.push({ path: `${at}.source`, message: `${source.id} takes ${p.name}, which a widget parameter cannot be named; add it by hand under a lowercase name if people need to filter by it` });
    }

    const fields: Json = {};
    const withheld: string[] = [];
    const sensitive: string[] = [];
    for (const [name, raw] of Object.entries(props)) {
      if (name === recordId) continue;
      const s = deref(spec, raw) ?? {};
      if (!KEY.test(name)) { review.push({ path: `${at}.fields`, message: `${name} can't be a field name; it stays inside Cordon until you map it` }); continue; }
      if (NEVER.test(name)) { withheld.push(name); review.push({ path: `${at}.withheld`, message: `${name} looks like a secret, so it is withheld and never sent` }); continue; }
      if (!isScalar(s)) { withheld.push(name); review.push({ path: `${at}.withheld`, message: `${name} is ${typesOf(s).join(' or ') || 'nested data'}, which the widgets don't show, so it is withheld` }); continue; }
      const f = fieldFor(name, s);
      fields[name] = f.spec;
      if (f.sensitive !== undefined) sensitive.push(`${name} (${f.sensitive === 'mask' ? 'masked' : 'hidden'})`);
    }
    if (sensitive.length > 0) review.push({ path: `${at}.fields`, message: `Only the role "admin" sees ${sensitive.join(', ')}. Replace "admin" with your own role names, or loosen it` });
    if (Object.keys(fields).length === 0) { skipped.push({ path: source.id, message: 'returns no field the widgets can show' }); continue; }

    const widget: Json = {
      title: label(wid),
      kind: list === undefined ? 'detail' : 'table',
      source: { op: source.id, ...(params.length === 0 ? {} : { params }) },
      ...(lookup === undefined ? {} : { lookup: { op: lookup.id } }),
      ...(recordId === undefined || recordId === 'id' ? {} : { recordId }),
      ...(withheld.length === 0 ? {} : { withheld }),
      requires: { permission: `${wid}:read` },
      fields,
    };
    used.add(source.id);
    if (lookup !== undefined) used.add(lookup.id);
    review.push({ path: `${at}.requires`, message: `Who sees ${label(wid).toLowerCase()} is the permission "${wid}:read". Rename it to the permission your API already checks` });
    if (recordId === undefined) review.push({ path: at, message: `${source.id} returns no id field, so this widget has no actions` });

    // Actions: writes on one record, under the record's own path.
    const recordPath = lookup?.path;
    const actions: Json = {};
    if (recordPath !== undefined && recordId !== undefined) {
      const writes = ops.filter((o) => o.method !== 'get' && (o.path === recordPath || o.path.startsWith(`${recordPath}/`)));
      const decisions = ops.filter((o) => isDecision(o) && o.path.startsWith(`${recordPath}/`));
      for (const w of writes) {
        const aid = snake(w.id);
        const aat = `${at}.actions.${aid}`;
        const input: Json = {};
        const bodyProps = w.body?.properties ?? {};
        const required = new Set(w.body?.required ?? []);
        let unusable: string | undefined;
        for (const [name, raw] of Object.entries(bodyProps)) {
          const s = deref(spec, raw) ?? {};
          const t = typesOf(s);
          const num = t.includes('number') || t.includes('integer');
          if (!KEY.test(name) || !(num || t.includes('string'))) {
            if (required.has(name)) unusable = `requires ${name}, which a button form can't send (${t.join(' or ') || 'unknown type'})`;
            else review.push({ path: `${aat}.input`, message: `${name} is left out: a button form can't send it` });
            continue;
          }
          const spec2: Json = { type: num ? 'number' : 'string', label: label(name) };
          if (!required.has(name)) spec2.required = false;
          const min = typeof s.minimum === 'number' ? s.minimum : typeof s.exclusiveMinimum === 'number' ? s.exclusiveMinimum : undefined;
          if (num && min !== undefined) spec2.min = min;
          if (num && typeof s.maximum === 'number') spec2.max = s.maximum;
          if (!num && typeof s.maxLength === 'number') spec2.maxLength = s.maxLength;
          if (num && MONEY.test(name) && min === undefined) spec2.min = 0.01;
          if (s.enum !== undefined) review.push({ path: `${aat}.input.${name}`, message: `${name} takes one of ${s.enum.map(String).join(', ')}; people type it, so add a rule if a wrong value matters` });
          input[name] = spec2;
        }
        if (unusable !== undefined) { skipped.push({ path: w.id, message: unusable }); continue; }
        const destructive = w.method === 'delete';
        const rules: Json[] = [];
        const del = decisions.length === 1 ? decisions[0] : decisions.find((d) => words(d.id).some((x) => x.length > 3 && words(w.id).some((y) => y.startsWith(x.slice(0, 5)) || x.startsWith(y.slice(0, 5)))));
        if (del !== undefined) {
          rules.push({ id: snake(del.id).replace(/_/g, '-'), delegate: { op: del.id }, approvers: ['admin'] });
          used.add(del.id);
          review.push({ path: `${aat}.rules`, message: `Your backend's ${del.id} answers allow, approval or block before each ${label(w.id)}. Check that it belongs to this action` });
        }
        const money = Object.keys(input).find((k) => MONEY.test(k) && (input[k] as Json).type === 'number');
        if (money !== undefined) {
          const cap = Object.keys(fields).find((f) => /(refundable|remaining|available|balance|outstanding|due)/.test(f));
          review.push({ path: `${aat}.rules`, message: `Set a limit on ${money}${cap === undefined ? '' : ` (for example, no more than record.${cap})`} and an amount above which a manager approves` });
        }
        actions[aid] = {
          label: w.summary !== undefined && w.summary.length <= 40 ? w.summary : label(w.id),
          execute: { op: w.id },
          requires: { permission: `${wid}:${aid}` },
          ...(Object.keys(input).length === 0 ? {} : { input }),
          ...(rules.length === 0 ? {} : { rules }),
          default: destructive ? 'approval' : 'allow',
          agents: destructive ? 'never' : 'approval',
          approvers: ['admin'],
        };
        used.add(w.id);
        review.push({ path: `${aat}.requires`, message: `${label(w.id)} needs the permission "${wid}:${aid}". Rename it to yours; until your API grants it, nobody sees the button` });
        review.push({ path: `${aat}.agents`, message: `${destructive ? `${label(w.id)} is never offered to AI agents, and people need an approval` : `${label(w.id)} through an AI agent waits for an approval`}. Approvals go to the role "admin": replace it with yours` });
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
