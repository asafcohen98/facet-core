// The mapping manifest: one YAML registry that binds each widget, field and action to signals from the
// company's own stack (permissions via the AuthAdapter, roles, flags via the FlagsAdapter), to backend
// operations via the BackendAdapter, and to rules on the real input. Conditions are structured data
// evaluated by `holds` (no expressions, no eval). Everything not listed is denied.
import { parse } from 'yaml';
import { z } from 'zod';

const KEY = /^[a-z][a-z0-9_]{0,59}$/;
const PERMISSION = /^[a-z][a-z0-9_.:-]{0,99}$/;
const key = z.string().regex(KEY, { error: 'lowercase letters, digits and "_", starting with a letter' });
/** A name the company's API uses for a field, parameter or input: camelCase and snake_case both. */
const PROP = /^(?!__proto__$|constructor$|prototype$)[A-Za-z_][A-Za-z0-9_]{0,79}$/;
const prop = z.string().regex(PROP, { error: 'letters, digits and "_", as the API names it' });
/**
 * A field of a record, as the API names it: `status`, or a path into what the record holds, `address.city`. A
 * segment that is a list ends in `[]`: `zones[].name` is the name of each of the record's zones.
 */
export const FIELD_KEY = /^(?!.*(?:^|\.)(?:__proto__|constructor|prototype)(?:\[\])?(?:\.|$))[A-Za-z_][A-Za-z0-9_]{0,79}(\[\])?(\.[A-Za-z_][A-Za-z0-9_]{0,79}(\[\])?){0,5}$/;
const fieldKey = z.string().max(300).regex(FIELD_KEY, { error: 'a field name as the API names it, or a dot path into the record (`address.city`, `zones[].name`)' });
/** A dot path into a response, e.g. `data` or `result.items`. */
const responsePath = z.string().regex(/^(?!.*(?:^|\.)(?:__proto__|constructor|prototype)(?:\.|$))[A-Za-z_][A-Za-z0-9_]{0,79}(\.[A-Za-z_][A-Za-z0-9_]{0,79}){0,4}$/);
const op = z.string().regex(/^[A-Za-z][A-Za-z0-9_./-]{0,119}$/, { error: 'an operation name: letters, digits, "_", ".", "/" and "-"' });
const ruleId = z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/, { error: 'lowercase letters, digits, "_" and "-"' });
const text = (max: number) => z.string().trim().min(1).max(max);
const roles = z.array(key).min(1).max(20);

/** A value in a condition: a literal, or a path into the evaluation scope (`record.amount_paid`). */
export const Operand = z.union([z.number(), z.string().max(200), z.boolean(), z.strictObject({ from: z.string().regex(/^(input|record|flags|user)\.[A-Za-z0-9_.]+$/) })]);
export type Operand = z.infer<typeof Operand>;

export const Condition = z.union([
  z.strictObject({
    field: z.string().regex(/^(input|record|flags|user)\.[A-Za-z0-9_.]+$/, { error: 'a path under input., record., flags. or user.' }),
    op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in']),
    value: z.union([Operand, z.array(z.union([z.number(), z.string().max(200)])).max(50)]),
  }),
  z.strictObject({ roles: roles }),
  z.strictObject({ notRoles: roles }),
  z.strictObject({ flag: key }),
]);
export type Condition = z.infer<typeof Condition>;

export const Requires = z.strictObject({
  permission: z.string().regex(PERMISSION).optional(),
  flag: key.optional(),
  roles: roles.optional(),
});
export type Requires = z.infer<typeof Requires>;

export const FieldSpec = z.strictObject({
  label: text(120),
  format: z.enum(['text', 'currency', 'date', 'status']).default('text'),
  /** Who sees the clear value. Absent: everyone who sees the widget. */
  show: z.strictObject({ roles: roles }).optional(),
  /** What everyone else gets. */
  otherwise: z.enum(['mask', 'hide']).default('hide'),
  toModel: z.boolean().default(false),
});
export type FieldSpec = z.infer<typeof FieldSpec>;

export const InputSpec = z
  .strictObject({
    /** `choice` is one of `options` (a picker, re-checked at action time); `boolean` is a yes / no switch. */
    type: z.enum(['number', 'string', 'choice', 'boolean']),
    label: text(120),
    required: z.boolean().default(true),
    min: z.number().optional(),
    /** A literal, or a record field resolved at render (shown as the max) and re-checked at action time. */
    max: z.union([z.number(), z.strictObject({ from: z.string().regex(/^record\.[A-Za-z0-9_.]+$/) })]).optional(),
    maxLength: z.number().int().min(1).max(10_000).optional(),
    /** The values a `choice` accepts, in the order the picker shows them. */
    options: z.array(z.string().min(1).max(120)).min(1).max(50).optional(),
  })
  .superRefine((s, ctx) => {
    if (s.type === 'choice') {
      if (s.options === undefined) ctx.addIssue({ code: 'custom', path: ['options'], message: 'a choice needs its options' });
      else if (new Set(s.options).size !== s.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'options must not repeat' });
    } else if (s.options !== undefined) ctx.addIssue({ code: 'custom', path: ['options'], message: 'only a choice takes options' });
    if (s.type !== 'number' && (s.min !== undefined || s.max !== undefined)) ctx.addIssue({ code: 'custom', path: ['type'], message: 'min and max apply to a number' });
    if (s.type !== 'string' && s.maxLength !== undefined) ctx.addIssue({ code: 'custom', path: ['maxLength'], message: 'maxLength applies to a string' });
  });
export type InputSpec = z.infer<typeof InputSpec>;

export const WhenRule = z.strictObject({
  id: ruleId,
  when: z.array(Condition).min(1).max(10),
  decision: z.enum(['allow', 'approval', 'block']),
  approvers: roles.optional(),
  reason: text(300),
});
export type WhenRule = z.infer<typeof WhenRule>;

/**
 * Logic that needs history or cross-record state stays in the company's backend. A delegate rule asks a
 * backend decision op (a read op called with the record id and the input) and enforces its answer:
 * `{ decision: 'allow' | 'approval' | 'block', reason?: string }`. An error or an unknown answer blocks.
 */
export const DelegateRule = z.strictObject({
  id: ruleId,
  delegate: z.strictObject({ op }),
  approvers: roles.optional(),
});
export type DelegateRule = z.infer<typeof DelegateRule>;

export const Rule = z.union([WhenRule, DelegateRule]);
export type Rule = z.infer<typeof Rule>;
export const isDelegate = (r: Rule): r is DelegateRule => 'delegate' in r;

export const ActionSpec = z.strictObject({
  label: text(120),
  execute: z.strictObject({ op }),
  requires: Requires.default({}),
  input: z.record(prop, InputSpec).default({}),
  /** First match wins. */
  rules: z.array(Rule).max(20).default([]),
  default: z.enum(['allow', 'approval', 'block']).default('block'),
  approvers: roles.optional(),
  /**
   * When an AI agent acts for the person (an MCP client, or any delegated token). An agent never gets
   * more than its person: `allow` runs the person's own rules, `approval` adds a human approval to
   * anything the rules would allow, `never` keeps the action off agents entirely.
   */
  agents: z.enum(['allow', 'approval', 'never']).default('allow'),
  /**
   * When the company's own widget, lifted into an agent (`pnpm widget:extract`), runs this action by
   * calling its API (facet_http). Cordon cannot tell a person's click there from a call the agent's
   * model made, so `approval` (the default) adds a person's approval to anything the rules would allow.
   * `allow` runs the person's own rules (and `agents`), as on the company's site: set it only for actions
   * that are safe for the assistant to run on its own.
   */
  lifted: z.enum(['approval', 'allow']).default('approval'),
});
export type ActionSpec = z.infer<typeof ActionSpec>;

/** Who a record belongs to, as the signed-in person's own identity says: their tenant, their user id, or one of their attributes. */
const owner = z.union([z.literal('tenant'), z.literal('user'), z.string().regex(/^attributes\.[A-Za-z_][A-Za-z0-9_]{0,59}$/, { error: 'tenant, user, or attributes.<name>' })]);
export type AccessOwner = z.infer<typeof owner>;

/**
 * Which records this person may reach, checked by Cordon on every read and again before every action, whatever
 * the backend's own credential can reach. A backend Cordon calls with a service key or client credentials sees
 * every customer's records; without `access`, the only check is the widget's `requires`, which says the person
 * may use the widget, not that this record is theirs.
 *   params:     a source parameter that must be the person's own (`teamId: tenant`). Cordon fills it in when the
 *               caller leaves it out and refuses any other value, so nobody can ask for another team's list.
 *   match:      a record field that must equal the person's own (`team_id` is `tenant`). Records that don't
 *               match are dropped from a list and refused for an action. A missing field never matches.
 *   permission: asked of the policy engine for each record, with the record as the resource
 *               (`{ type: <widget>, id }`), on every render and live before every action.
 *   enforcedBy: `backend` states that the backend itself checks the person on every call. Cordon accepts it
 *               only where the backend is told who asks (a per-call Cordon token, or the identity headers).
 */
export const AccessSpec = z.strictObject({
  params: z.record(prop, owner).optional(),
  match: z.array(z.strictObject({ field: fieldKey, is: owner })).min(1).max(5).optional(),
  permission: z.string().regex(PERMISSION).optional(),
  enforcedBy: z.literal('backend').optional(),
}).refine((a) => a.params !== undefined || a.match !== undefined || a.permission !== undefined || a.enforcedBy !== undefined, 'give at least one of params, match, permission or enforcedBy');
export type AccessSpec = z.infer<typeof AccessSpec>;

/** Does the manifest have Cordon check the records itself (not only rely on the backend)? */
export const cordonScopesRecords = (a: AccessSpec | undefined): boolean => a !== undefined && (a.params !== undefined || a.match !== undefined || a.permission !== undefined);

export const WidgetSpec = z.strictObject({
  title: text(120),
  kind: z.enum(['table', 'detail']),
  /** `items`: where the list sits in a response that wraps it, such as `data` in `{ "data": [...] }`. */
  source: z.strictObject({ op, params: z.array(prop).max(10).default([]), items: responsePath.optional() }),
  /** Reads one record by id; the Action Gate uses it to re-read the record before every action. */
  /** `record`: where the record sits in a response that wraps it, such as `data` in `{ "data": {...} }`. */
  lookup: z.strictObject({ op, record: responsePath.optional() }).optional(),
  recordId: prop.default('id'),
  /** Backend fields deliberately kept inside the proxy (never sent). The contract check fails on any field the backend returns that is neither mapped nor withheld. */
  withheld: z.array(fieldKey).max(1000).default([]),
  requires: Requires.default({}),
  /** Which records this person may reach (see AccessSpec). */
  access: AccessSpec.optional(),
  fields: z.record(fieldKey, FieldSpec),
  actions: z.record(key, ActionSpec).default({}),
});
export type WidgetSpec = z.infer<typeof WidgetSpec>;

/** A dot path to one plain value in a response, e.g. `limits.currentUsage.channels`. */
const fieldPath = z.string().regex(/^(?!.*(?:^|\.)(?:__proto__|constructor|prototype)(?:\.|$))[A-Za-z_][A-Za-z0-9_]{0,79}(\.[A-Za-z_][A-Za-z0-9_]{0,79}){0,5}$/, { error: 'a dot path of field names, as the API names them' });

/**
 * Background settings a lifted page reads around its main list: the shop's settings, the list of channels,
 * the plan's limits. The organisation's own configuration, not customer records. Only the fields listed pass,
 * each a plain value (or a list of them); every read is checked against `requires` and logged.
 */
export const ContextSpec = z.strictObject({
  label: text(120),
  /** The read op, and which of the page's own arguments it may pass on. */
  source: z.strictObject({ op, params: z.array(prop).max(10).default([]) }),
  /** The fields that pass, as dot paths from each record (from each item when the answer is a list). */
  fields: z.array(fieldPath).min(1).max(200),
  requires: Requires.default({}),
  /** Which organisation's (or person's) settings this person may read: `params` and `enforcedBy`, as a widget's `access`. */
  access: z.strictObject({ params: z.record(prop, owner).optional(), enforcedBy: z.literal('backend').optional() })
    .refine((a) => a.params !== undefined || a.enforcedBy !== undefined, 'give params or enforcedBy').optional(),
  /** Only these widgets' pages may read it. Absent: any widget's page. */
  widgets: z.array(key).min(1).max(50).optional(),
});
export type ContextSpec = z.infer<typeof ContextSpec>;

const ManifestDoc = z.strictObject({
  version: z.literal(1),
  approvals: z.strictObject({ ttlSeconds: z.number().int().min(60).max(7 * 86_400) }).default({ ttlSeconds: 86_400 }),
  widgets: z.record(key, WidgetSpec),
  context: z.record(key, ContextSpec).default({}),
});

export interface Manifest extends z.infer<typeof ManifestDoc> {
  /** Every flag key the manifest refers to: what the FlagsAdapter is asked for. */
  readonly flags: readonly string[];
}

export class ManifestError extends Error {}

function flagsOf(doc: z.infer<typeof ManifestDoc>): string[] {
  const out = new Set<string>();
  const fromConds = (cs: readonly Condition[]) => {
    for (const c of cs) {
      if ('flag' in c) out.add(c.flag);
      if ('field' in c && c.field.startsWith('flags.')) out.add(c.field.slice(6));
    }
  };
  for (const w of Object.values(doc.widgets)) {
    if (w.requires.flag !== undefined) out.add(w.requires.flag);
    for (const a of Object.values(w.actions)) {
      if (a.requires.flag !== undefined) out.add(a.requires.flag);
      for (const r of a.rules) if (!isDelegate(r)) fromConds(r.when);
    }
  }
  for (const c of Object.values(doc.context)) if (c.requires.flag !== undefined) out.add(c.requires.flag);
  return [...out].sort();
}

/** Parses and validates a manifest. Throws ManifestError with every problem it finds. */
export function loadManifest(yamlText: string): Manifest {
  let raw: unknown;
  try {
    raw = parse(yamlText, { maxAliasCount: 0, prettyErrors: true });
  } catch (e) {
    throw new ManifestError(`not valid YAML: ${e instanceof Error ? (e.message.split('\n')[0] ?? '') : ''}`);
  }
  const parsed = ManifestDoc.safeParse(raw);
  if (!parsed.success) {
    throw new ManifestError(parsed.error.issues.map((i) => `${i.path.join('.') || 'manifest'}: ${i.message}`).join('\n'));
  }
  const doc = parsed.data;
  const problems: string[] = [];
  for (const [wid, w] of Object.entries(doc.widgets)) {
    for (const p of Object.keys(w.access?.params ?? {})) {
      if (!w.source.params.includes(p)) problems.push(`widgets.${wid}.access.params.${p}: not one of the source's params`);
    }
    for (const [aid, a] of Object.entries(w.actions)) {
      const where = `widgets.${wid}.actions.${aid}`;
      if (w.lookup === undefined) problems.push(`${where}: the widget needs a lookup op so actions can re-read the record`);
      if (a.default === 'approval' && a.approvers === undefined) problems.push(`${where}: default approval needs approvers`);
      if (a.agents === 'approval' && a.approvers === undefined) problems.push(`${where}: agents: approval needs approvers`);
      for (const r of a.rules) {
        if (isDelegate(r)) {
          if (r.approvers === undefined) problems.push(`${where}.rules.${r.id}: a delegate rule needs approvers (the backend may answer approval)`);
          continue;
        }
        if (r.decision === 'approval' && r.approvers === undefined) problems.push(`${where}.rules.${r.id}: approval needs approvers`);
        for (const c of r.when) {
          const paths = ['field' in c ? c.field : undefined, 'value' in c && typeof c.value === 'object' && c.value !== null && 'from' in c.value ? c.value.from : undefined];
          for (const p of paths) {
            if (p?.startsWith('input.') === true && !Object.hasOwn(a.input, p.slice(6))) problems.push(`${where}.rules.${r.id}: ${p} is not a declared input`);
          }
        }
      }
    }
  }
  for (const [cid, c] of Object.entries(doc.context)) {
    for (const p of Object.keys(c.access?.params ?? {})) {
      if (!c.source.params.includes(p)) problems.push(`context.${cid}.access.params.${p}: not one of the source's params`);
    }
    for (const w of c.widgets ?? []) if (!Object.hasOwn(doc.widgets, w)) problems.push(`context.${cid}.widgets: ${w} is not a widget`);
    if (new Set(c.fields).size !== c.fields.length) problems.push(`context.${cid}.fields: a field is listed twice`);
  }
  if (problems.length > 0) throw new ManifestError(problems.join('\n'));
  return { ...doc, flags: flagsOf(doc) };
}

/** The scope a condition is evaluated in. */
export interface Scope {
  readonly input?: Readonly<Record<string, unknown>>;
  readonly record?: unknown;
  readonly flags: Readonly<Record<string, boolean>>;
  readonly user: { readonly roles: readonly string[]; readonly [k: string]: unknown };
}

/** Own-property read of a dot path; never walks the prototype chain. */
export function readPath(value: unknown, path: string): unknown {
  let cur = value;
  for (const k of path.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, k)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export const resolve = (scope: Scope, path: string): unknown => readPath(scope, path);

const isPlainValue = (v: unknown): v is string | number | boolean | null => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/**
 * A field's value in a record, by its key (see FIELD_KEY): a plain value, or for a key through lists the list
 * of values, one per item (a list in a list gives a list of lists). Undefined when the record does not hold it.
 * Objects never come back: only plain values, so a key can't pass more than it names.
 */
export function readField(record: unknown, key: string): unknown {
  const walk = (cur: unknown, segs: readonly string[]): unknown => {
    if (segs.length === 0) return isPlainValue(cur) ? cur : undefined;
    const [seg = '', ...rest] = segs;
    const list = seg.endsWith('[]');
    const name = list ? seg.slice(0, -2) : seg;
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, name)) return undefined;
    const v = (cur as Record<string, unknown>)[name];
    if (!list) return walk(v, rest);
    if (v === null) return null;
    if (!Array.isArray(v)) return undefined;
    return v.slice(0, 200).map((item) => walk(item, rest) ?? null);
  };
  return walk(record, key.split('.'));
}

/** A record shaped back from its fields' keys and values: `{ "address.city": "Austin" }` gives `{ address: { city: "Austin" } }`. */
export function unflattenFields(values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const put = (into: Record<string, unknown>, segs: readonly string[], value: unknown) => {
    const [seg = '', ...rest] = segs;
    const list = seg.endsWith('[]');
    const name = list ? seg.slice(0, -2) : seg;
    if (name === '__proto__' || name === 'constructor' || name === 'prototype') return;
    if (rest.length === 0) {
      into[name] = value;
      return;
    }
    if (list) {
      if (!Array.isArray(value)) {
        if (!Object.hasOwn(into, name)) into[name] = value === null ? null : [];
        return;
      }
      const arr = Array.isArray(into[name]) ? (into[name] as Record<string, unknown>[]) : [];
      into[name] = arr;
      value.forEach((v, i) => {
        const item = typeof arr[i] === 'object' && arr[i] !== null ? arr[i] : (arr[i] = {});
        put(item, rest, v);
      });
      return;
    }
    const inner = typeof into[name] === 'object' && into[name] !== null && !Array.isArray(into[name]) ? (into[name] as Record<string, unknown>) : {};
    into[name] = inner;
    put(inner, rest, value);
  };
  for (const [k, v] of Object.entries(values)) put(out, k.split('.'), v);
  return out;
}

/** Does a condition refer to the action's input? Such conditions can only be decided at action time. */
export const usesInput = (c: Condition): boolean =>
  ('field' in c && c.field.startsWith('input.')) || ('value' in c && typeof c.value === 'object' && c.value !== null && !Array.isArray(c.value) && 'from' in c.value && c.value.from.startsWith('input.'));

/** Evaluates one condition. Fails closed: a missing value never satisfies a comparison. */
export function holds(c: Condition, scope: Scope): boolean {
  if ('roles' in c) return c.roles.some((r) => scope.user.roles.includes(r));
  if ('notRoles' in c) return !c.notRoles.some((r) => scope.user.roles.includes(r));
  if ('flag' in c) return scope.flags[c.flag] === true;
  const left = resolve(scope, c.field);
  if (left === undefined || left === null) return false;
  const right = typeof c.value === 'object' && c.value !== null && !Array.isArray(c.value) ? resolve(scope, c.value.from) : c.value;
  if (right === undefined || right === null) return false;
  const num = (v: unknown) => (typeof v === 'number' ? v : Number.NaN);
  switch (c.op) {
    case 'eq': return left === right;
    case 'ne': return left !== right;
    case 'gt': return num(left) > num(right);
    case 'gte': return num(left) >= num(right);
    case 'lt': return num(left) < num(right);
    case 'lte': return num(left) <= num(right);
    case 'in': return Array.isArray(right) && right.includes(left as never);
    case 'not_in': return Array.isArray(right) && !right.includes(left as never);
  }
}

export const allHold = (cs: readonly Condition[], scope: Scope): boolean => cs.every((c) => holds(c, scope));

export interface ManifestChange {
  /** Dotted path; rules are named by their id, other lists of objects by position. */
  readonly path: string;
  readonly change: 'added' | 'removed' | 'changed';
  readonly from?: unknown;
  readonly to?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Lists of objects are compared item by item (by `id` when every item has one); lists of values as a whole. */
const keyed = (v: unknown): Record<string, unknown> | undefined => {
  if (isObject(v)) return v;
  if (!Array.isArray(v) || v.length === 0 || !v.every(isObject)) return undefined;
  const ids = v.map((x) => x.id);
  const byId = ids.every((id) => typeof id === 'string') && new Set(ids).size === ids.length;
  return Object.fromEntries(v.map((x, i) => [byId ? String(x.id) : String(i), x]));
};

/** What changed between two valid manifests, setting by setting, in path order. */
export function diffManifests(before: Manifest, after: Manifest): ManifestChange[] {
  const out: ManifestChange[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    const ka = keyed(a);
    const kb = keyed(b);
    if (ka !== undefined && kb !== undefined) {
      for (const k of new Set([...Object.keys(ka), ...Object.keys(kb)])) {
        const p = path === '' ? k : `${path}.${k}`;
        if (!Object.hasOwn(kb, k)) out.push({ path: p, change: 'removed' });
        else if (!Object.hasOwn(ka, k)) out.push({ path: p, change: 'added' });
        else walk(ka[k], kb[k], p);
      }
      return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path, change: 'changed', from: a, to: b });
  };
  const { flags: _fa, ...a } = before;
  const { flags: _fb, ...b } = after;
  walk(a, b, '');
  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

export * from './check';

/** Every backend operation the manifest calls (sources, lookups, actions, delegate rules). */
export function manifestOps(m: Manifest): string[] {
  const ops = new Set<string>();
  for (const w of Object.values(m.widgets)) {
    ops.add(w.source.op);
    if (w.lookup !== undefined) ops.add(w.lookup.op);
    for (const a of Object.values(w.actions)) {
      ops.add(a.execute.op);
      for (const r of a.rules) if (isDelegate(r)) ops.add(r.delegate.op);
    }
  }
  for (const c of Object.values(m.context)) ops.add(c.source.op);
  return [...ops].sort();
}

const isPlain = (v: unknown) => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/**
 * Only the listed fields of a context read: each path keeps the plain value (or list of plain values) at it,
 * and nothing else. A list anywhere along a path is kept as a list, each item cut the same way. An object at
 * a path passes nothing: its own fields must be listed.
 */
export function pickFields(value: unknown, paths: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((v) => pickFields(v, paths));
  if (typeof value !== 'object' || value === null) return null;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const deeper = new Map<string, string[]>();
  for (const p of paths) {
    const dot = p.indexOf('.');
    if (dot < 0) {
      if (!Object.hasOwn(src, p)) continue;
      const v = src[p];
      if (isPlain(v)) out[p] = v;
      else if (Array.isArray(v) && v.every(isPlain)) out[p] = [...(v as unknown[])];
      continue;
    }
    const head = p.slice(0, dot);
    deeper.set(head, [...(deeper.get(head) ?? []), p.slice(dot + 1)]);
  }
  for (const [head, rest] of deeper) {
    if (!Object.hasOwn(src, head)) continue;
    const v = src[head];
    out[head] = v === null ? null : pickFields(v, rest);
  }
  return out;
}

export * from './generate';
export * from './connect';
export * from './suggest';

export { graphqlOperation, graphqlToOpenApi, loadApiDescription, loadGraphqlSchema, mergeApiDescriptions, serverBasePath, swagger2ToOpenApi, type ApiDescription, type ApiKind, type ApiPart, type GraphqlOperation } from './api-description';
