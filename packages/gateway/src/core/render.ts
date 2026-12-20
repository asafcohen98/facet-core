// Render-time policy (principle 2a): every element passes these checks before it renders, not only
// before it acts. Pure functions over an approved manifest, the viewer and the clock. The gateway
// applies the same decision to the data it returns, so the browser never receives what policy hides.
import { ruleRef, type Audience, type Condition, type Manifest, type TimeWindow } from '@facet/runtime';
import type { Surface } from './sessions';

/** Who is looking: role and surface from the verified session, tier and residency from the tenant record. */
export interface Viewer {
  readonly tenantId: string;
  readonly role: string;
  readonly surface: Surface;
  readonly tier: string;
  readonly dataResidency: string;
}

export type FieldTreatment = 'clear' | 'masked' | 'hidden';

export interface RenderDeny {
  readonly decision: 'deny';
  readonly element: string;
  readonly rule: string;
  readonly reason: string;
}

export interface RenderAllow {
  readonly decision: 'allow' | 'mask';
  readonly element: string;
  /** The rule named in the audit log: the first that changed what is shown, else the manifest. */
  readonly rule: string;
  /** Every rule that applied, in evaluation order. */
  readonly rules: readonly string[];
  /** Treatment for every field the manifest classifies. Anything not listed never leaves the gateway. */
  readonly fields: Readonly<Record<string, FieldTreatment>>;
  readonly rowScopes: readonly { readonly rule: string; readonly keep: readonly Condition[] }[];
  readonly maxRows?: { readonly rule: string; readonly value: number };
  readonly readsPerMinute?: { readonly rule: string; readonly value: number };
  readonly export: { readonly allowed: boolean; readonly rule: string };
  readonly copy: { readonly allowed: boolean; readonly rule: string };
}

export type RenderDecision = RenderAllow | RenderDeny;

export const MASK = '••••••';

// ---------- matching ----------

export function matchesAudience(a: Audience, v: Pick<Viewer, 'tier' | 'role' | 'tenantId'>): boolean {
  return (a.tiers === undefined || a.tiers.includes(v.tier))
    && (a.roles === undefined || a.roles.includes(v.role))
    && (a.accounts === undefined || a.accounts.includes(v.tenantId));
}

const DAY_INDEX: Record<string, TimeWindow['days'][number]> = { Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat', Sun: 'sun' };
const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Is `now` inside the window, in the window's own time zone? A window with start > end spans midnight. */
export function inWindow(w: TimeWindow, now: number): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: w.timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const t = Number(get('hour')) * 60 + Number(get('minute'));
  const today = DAY_INDEX[get('weekday')];
  const start = minutes(w.start);
  const end = minutes(w.end);
  if (start < end) return today !== undefined && w.days.includes(today) && t >= start && t < end;
  // Overnight: the part after midnight belongs to the window that started the day before.
  const order = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
  const idx = today === undefined ? -1 : order.indexOf(today);
  const yesterday = order[(idx + 6) % 7];
  return (today !== undefined && w.days.includes(today) && t >= start) || (yesterday !== undefined && w.days.includes(yesterday) && t < end);
}

export function describeWindow(w: TimeWindow): string {
  const days = w.days.join(', ');
  return `${days}, ${w.start} to ${w.end} (${w.timeZone})`;
}

/** Own-property read of a dot path; never walks the prototype chain. */
export function readPath(record: unknown, path: string): unknown {
  let cur: unknown = record;
  for (const key of path.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

const same = (a: unknown, b: unknown): boolean => a === b;

/**
 * A row condition. Fails closed: a record that does not carry the field never passes, whatever the
 * operator, so a scope can never be satisfied by leaving its field out.
 */
export function holds(c: Condition, record: unknown): boolean {
  const v = readPath(record, c.field);
  if (v === undefined) return false;
  const values = Array.isArray(c.value) ? c.value : [c.value];
  const contains = (): boolean => {
    if (Array.isArray(v)) return values.some((x) => v.some((y) => same(x, y)));
    if (typeof v === 'string') return values.some((x) => typeof x === 'string' && v.includes(x));
    return false;
  };
  switch (c.op) {
    case 'eq': return values.length === 1 && same(v, values[0]);
    case 'ne': return !(values.length === 1 && same(v, values[0]));
    case 'in': return values.some((x) => same(v, x));
    case 'not-in': return !values.some((x) => same(v, x));
    case 'contains': return contains();
    case 'not-contains': return !contains();
  }
}

// ---------- the decision ----------

/** The render decision for one viewer and one element. `manifest` undefined: not approved, not shown. */
export function decideRender(element: string, manifest: Manifest | undefined, v: Viewer, now: number): RenderDecision {
  if (manifest === undefined) {
    return { decision: 'deny', element, rule: 'manifest:not-approved', reason: 'This element has no approved manifest yet.' };
  }
  const ref = (id: string) => ruleRef(manifest, id);
  const deny = (rule: string, reason: string): RenderDeny => ({ decision: 'deny', element, rule, reason });
  const r = manifest.render;
  const l = manifest.lifecycle;
  if (l.status === 'deprecated' && l.deprecatedOn !== undefined && l.deprecatedOn <= new Date(now).toISOString().slice(0, 10)) {
    return deny(ref('lifecycle:retired'), `This element was retired on ${l.deprecatedOn}.`);
  }
  if (r.audience !== undefined && !r.audience.allow.some((a) => matchesAudience(a, v))) return deny(ref(r.audience.id), r.audience.reason);
  if (r.surfaces !== undefined && !r.surfaces.allow.includes(v.surface)) return deny(ref(r.surfaces.id), r.surfaces.reason);
  if (r.residency !== undefined && !r.residency.regions.includes(v.dataResidency)) return deny(ref(r.residency.id), r.residency.reason);
  for (const t of r.timeWindows) {
    if (matchesAudience(t.when, v) && !inWindow(t.window, now)) return deny(ref(t.id), t.reason);
  }

  const rules: string[] = [];
  const fields: Record<string, FieldTreatment> = {};
  for (const f of manifest.fields) fields[f.path] = f.classification === 'secret' ? 'hidden' : 'clear';
  if (manifest.fields.some((f) => f.classification === 'secret')) rules.push('default:secret-fields-hidden');
  for (const m of r.masks) {
    if (!matchesAudience(m.when, v)) continue;
    let changed = false;
    for (const f of manifest.fields) {
      if (!m.classifications.includes(f.classification) || fields[f.path] === 'hidden') continue;
      const next: FieldTreatment = m.treatment === 'hide' ? 'hidden' : 'masked';
      if (fields[f.path] !== next) {
        fields[f.path] = next;
        changed = true;
      }
    }
    if (changed) rules.push(ref(m.id));
  }
  const rowScopes = r.rowScopes.filter((s) => matchesAudience(s.when, v)).map((s) => ({ rule: ref(s.id), keep: s.keep }));
  rules.push(...rowScopes.map((s) => s.rule));

  let maxRows: RenderAllow['maxRows'];
  let readsPerMinute: RenderAllow['readsPerMinute'];
  for (const vol of r.volume) {
    if (!matchesAudience(vol.when, v)) continue;
    // Several rules can apply: the strictest wins.
    if (vol.maxRows !== undefined && (maxRows === undefined || vol.maxRows < maxRows.value)) maxRows = { rule: ref(vol.id), value: vol.maxRows };
    if (vol.readsPerMinute !== undefined && (readsPerMinute === undefined || vol.readsPerMinute < readsPerMinute.value)) readsPerMinute = { rule: ref(vol.id), value: vol.readsPerMinute };
  }
  if (maxRows !== undefined) rules.push(maxRows.rule);
  if (readsPerMinute !== undefined && readsPerMinute.rule !== maxRows?.rule) rules.push(readsPerMinute.rule);

  // Export and copy are denied unless a rule allows them.
  const exp = r.export.find((e) => matchesAudience(e.when, v));
  const copy = r.copy.find((e) => matchesAudience(e.when, v));
  const shaping = Object.values(fields).some((t) => t !== 'clear') || rowScopes.length > 0 || maxRows !== undefined;
  // `mask` means a rule for this audience changed what is shown; secrets are hidden from everyone.
  const masked = r.masks.some((m) => rules.includes(ref(m.id)));
  const decision = masked || rowScopes.length > 0 ? 'mask' : 'allow';
  return {
    decision,
    element,
    rule: shaping ? (rules.find((x) => x !== 'default:secret-fields-hidden') ?? rules[0] ?? ref('render')) : ref('render'),
    rules,
    fields,
    rowScopes,
    ...(maxRows === undefined ? {} : { maxRows }),
    ...(readsPerMinute === undefined ? {} : { readsPerMinute }),
    export: exp === undefined ? { allowed: false, rule: 'default:export-denied' } : { allowed: true, rule: ref(exp.id) },
    copy: copy === undefined ? { allowed: false, rule: 'default:copy-denied' } : { allowed: true, rule: ref(copy.id) },
  };
}

// ---------- applying it to data ----------

const setPath = (target: Record<string, unknown>, path: string, value: unknown): void => {
  const keys = path.split('.');
  let cur = target;
  for (const k of keys.slice(0, -1)) {
    const next = Object.hasOwn(cur, k) ? cur[k] : undefined;
    if (typeof next !== 'object' || next === null || Array.isArray(next)) {
      const fresh: Record<string, unknown> = {};
      Object.defineProperty(cur, k, { value: fresh, enumerable: true, writable: true, configurable: true });
      cur = fresh;
    } else {
      cur = next as Record<string, unknown>;
    }
  }
  const last = keys.at(-1);
  if (last !== undefined) Object.defineProperty(cur, last, { value, enumerable: true, writable: true, configurable: true });
};

/**
 * Projects one record onto what this viewer may see: only fields the manifest classifies, hidden
 * fields dropped, masked strings replaced, other masked values nulled. Unknown fields never pass.
 */
export function projectRecord(record: unknown, d: RenderAllow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // Deepest paths last so a parent object never overwrites a projected child.
  const paths = Object.keys(d.fields).sort((a, b) => a.split('.').length - b.split('.').length);
  for (const p of paths) {
    const t = d.fields[p];
    if (t === 'hidden' || paths.some((q) => q !== p && q.startsWith(`${p}.`))) continue;
    const v = readPath(record, p);
    if (v === undefined) continue;
    setPath(out, p, t === 'masked' ? (typeof v === 'string' && v !== '' ? MASK : null) : structuredClone(v));
  }
  return out;
}

export const inScope = (record: unknown, d: RenderAllow): boolean => d.rowScopes.every((s) => s.keep.every((c) => holds(c, record)));

export interface Shaped {
  readonly body: unknown;
  readonly rowsRemoved: number;
  readonly rowsCapped: number;
}

/** Applies a decision to a list response: scope rows, cap them, project each. The envelope stays. */
export function shapeList(body: unknown, itemsPath: readonly string[], d: RenderAllow): Shaped {
  const items = itemsPath.reduce<unknown>((cur, k) => readPath(cur, k), body);
  if (!Array.isArray(items)) return { body: itemsPath.length === 0 ? [] : body, rowsRemoved: 0, rowsCapped: 0 };
  const kept = items.filter((r) => inScope(r, d));
  const capped = d.maxRows === undefined ? kept : kept.slice(0, d.maxRows.value);
  const projected = capped.map((r) => projectRecord(r, d));
  const shaped = { body: replaceAt(body, itemsPath, projected), rowsRemoved: items.length - kept.length, rowsCapped: kept.length - capped.length };
  return shaped;
}

export function replaceAt(body: unknown, path: readonly string[], value: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  const obj = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) Object.defineProperty(copy, k, { value: v, enumerable: true, writable: true, configurable: true });
  Object.defineProperty(copy, head, { value: replaceAt(obj[head], rest, value), enumerable: true, writable: true, configurable: true });
  return copy;
}

/** Fields shown in a treatment, for audit details. */
export const fieldsWith = (d: RenderAllow, t: FieldTreatment): string[] => Object.entries(d.fields).filter(([, x]) => x === t).map(([p]) => p);

const FORMULA = /^[=+\-@\t\r]/;
/** CSV with formula injection neutralised (a leading = + - @ tab or CR gets a quote prefix). */
export function toCsv(rows: readonly Record<string, unknown>[], columns: readonly { path: string; label: string }[]): string {
  const cell = (v: unknown): string => {
    let s = v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (FORMULA.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => cell(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => cell(readPath(r, c.path))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
