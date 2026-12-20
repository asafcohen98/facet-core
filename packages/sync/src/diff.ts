// Diff two contracts: the API spec (as Facet's resource model) and the component contracts.
// Pure; schema-only. Renames are detected from type, format, enum values and description similarity.
import type { ComponentContract, ContractsFile } from '@facet/contracts';
import { dice, shapeOf, tokens } from '@facet/mapper';
import type { ApiModel, Field, Resource } from '@facet/spec-parser';

export type Change =
  | { readonly kind: 'field-added'; readonly resource: string; readonly field: string }
  | { readonly kind: 'field-removed'; readonly resource: string; readonly field: string }
  | { readonly kind: 'field-renamed'; readonly resource: string; readonly from: string; readonly to: string; readonly similarity: number }
  | { readonly kind: 'type-changed'; readonly resource: string; readonly field: string; readonly from: string; readonly to: string }
  | { readonly kind: 'enum-value-added' | 'enum-value-removed'; readonly resource: string; readonly field: string; readonly value: string }
  | { readonly kind: 'action-added' | 'action-removed'; readonly resource: string; readonly action: string }
  | { readonly kind: 'resource-removed'; readonly resource: string }
  | { readonly kind: 'prop-added' | 'prop-removed'; readonly component: string; readonly prop: string; readonly required: boolean }
  | { readonly kind: 'prop-renamed'; readonly component: string; readonly from: string; readonly to: string; readonly similarity: number }
  | { readonly kind: 'prop-enum-value-removed'; readonly component: string; readonly prop: string; readonly value: string }
  | { readonly kind: 'event-added' | 'event-removed'; readonly component: string; readonly event: string }
  | { readonly kind: 'component-removed'; readonly component: string };

/** A rename needs at least this similarity; below it, the change is a removal plus an addition. */
export const RENAME_THRESHOLD = 0.6;

function allFields(r: Resource): Map<string, Field> {
  const m = new Map<string, Field>();
  for (const f of [...r.fields, ...(r.listFields ?? [])]) if (!m.has(f.path)) m.set(f.path, f);
  return m;
}

const typeKey = (f: Field) => `${f.type}|${f.format ?? ''}`;

/** How alike two fields are, by schema: same type and format required; then description, enum values and name. */
export function fieldSimilarity(a: Field, b: Field): number {
  if (typeKey(a) !== typeKey(b)) return 0;
  const desc = dice(tokens(a.description ?? '', { prose: true }), tokens(b.description ?? '', { prose: true }));
  const name = dice(tokens(a.path), tokens(b.path));
  const enums = a.enum && b.enum ? dice(a.enum.map(String), b.enum.map(String)) : a.enum || b.enum ? 0 : 1;
  return Math.round((0.55 * desc + 0.25 * enums + 0.2 * name) * 100) / 100;
}

/** Pair removed and added names greedily by similarity. */
function pairRenames<T>(removed: [string, T][], added: [string, T][], sim: (a: T, b: T) => number) {
  const pairs: { from: string; to: string; similarity: number }[] = [];
  const cand = removed.flatMap(([from, a]) => added.map(([to, b]) => ({ from, to, similarity: sim(a, b) })));
  cand.sort((x, y) => y.similarity - x.similarity);
  const usedF = new Set<string>();
  const usedT = new Set<string>();
  for (const c of cand) {
    if (c.similarity < RENAME_THRESHOLD || usedF.has(c.from) || usedT.has(c.to)) continue;
    usedF.add(c.from);
    usedT.add(c.to);
    pairs.push(c);
  }
  return pairs;
}

export function diffSpecs(before: ApiModel, after: ApiModel): Change[] {
  const changes: Change[] = [];
  const next = new Map(after.resources.map((r) => [r.id, r]));
  for (const r of before.resources) {
    const n = next.get(r.id);
    if (!n) {
      changes.push({ kind: 'resource-removed', resource: r.id });
      continue;
    }
    const a = allFields(r);
    const b = allFields(n);
    const removed = [...a].filter(([p]) => !b.has(p));
    const added = [...b].filter(([p]) => !a.has(p));
    const renames = pairRenames(removed, added, fieldSimilarity);
    for (const x of renames) changes.push({ kind: 'field-renamed', resource: r.id, ...x });
    for (const [p] of removed) if (!renames.some((x) => x.from === p)) changes.push({ kind: 'field-removed', resource: r.id, field: p });
    for (const [p] of added) if (!renames.some((x) => x.to === p)) changes.push({ kind: 'field-added', resource: r.id, field: p });
    // Same field (or renamed field): type and enum changes.
    const same: [Field, Field][] = [...a].filter(([p]) => b.has(p)).map(([p, f]) => [f, b.get(p) as Field]);
    for (const x of renames) same.push([a.get(x.from) as Field, b.get(x.to) as Field]);
    for (const [f, g] of same) {
      if (typeKey(f) !== typeKey(g)) changes.push({ kind: 'type-changed', resource: r.id, field: g.path, from: typeKey(f), to: typeKey(g) });
      const ea = (f.enum ?? []).map(String);
      const eb = (g.enum ?? []).map(String);
      for (const v of ea) if (!eb.includes(v)) changes.push({ kind: 'enum-value-removed', resource: r.id, field: g.path, value: v });
      for (const v of eb) if (!ea.includes(v)) changes.push({ kind: 'enum-value-added', resource: r.id, field: g.path, value: v });
    }
    const actsA = new Set(r.actions.map((x) => x.operationId));
    const actsB = new Set(n.actions.map((x) => x.operationId));
    for (const x of actsA) if (!actsB.has(x)) changes.push({ kind: 'action-removed', resource: r.id, action: x });
    for (const x of actsB) if (!actsA.has(x)) changes.push({ kind: 'action-added', resource: r.id, action: x });
  }
  return changes;
}

interface PropInfo {
  readonly kind: string;
  readonly enum: readonly string[];
  readonly description: string;
  readonly required: boolean;
}

/** Bindable props of a component as target paths (`rows[].name`), plus top-level ones. */
function propsOf(c: ComponentContract): Map<string, PropInfo> {
  const m = new Map<string, PropInfo>();
  const info = (p: { type: { kind: string; enum?: readonly (string | number)[] }; description?: string; required: boolean }): PropInfo => ({
    kind: p.type.kind,
    enum: (p.type.enum ?? []).map(String),
    description: p.description ?? '',
    required: p.required,
  });
  for (const p of c.props) m.set(p.name, info(p as Parameters<typeof info>[0]));
  for (const t of shapeOf(c).targets) m.set(t.path, info(t.prop as Parameters<typeof info>[0]));
  return m;
}

function propSimilarity(a: PropInfo, b: PropInfo): number {
  if (a.kind !== b.kind) return 0;
  const desc = dice(tokens(a.description, { prose: true }), tokens(b.description, { prose: true }));
  const enums = a.enum.length || b.enum.length ? dice([...a.enum], [...b.enum]) : 1;
  return Math.round((0.7 * desc + 0.3 * enums) * 100) / 100;
}

/** Changes between two contract files. A renamed prop keeps its kind and (mostly) its description. */
export function diffContracts(before: ContractsFile, after: ContractsFile): Change[] {
  const changes: Change[] = [];
  const next = new Map(after.components.map((c) => [c.name, c]));
  for (const c of before.components) {
    const n = next.get(c.name);
    if (!n) {
      changes.push({ kind: 'component-removed', component: c.name });
      continue;
    }
    const a = propsOf(c);
    const b = propsOf(n);
    // A renamed array prop renames all its item paths too; compare items by their own names.
    const removed = [...a].filter(([p]) => !b.has(p));
    const added = [...b].filter(([p]) => !a.has(p));
    const renames = pairRenames(removed, added, propSimilarity);
    for (const x of renames) changes.push({ kind: 'prop-renamed', component: c.name, ...x });
    for (const [p, i] of removed) if (!renames.some((x) => x.from === p)) changes.push({ kind: 'prop-removed', component: c.name, prop: p, required: i.required });
    for (const [p, i] of added) if (!renames.some((x) => x.to === p)) changes.push({ kind: 'prop-added', component: c.name, prop: p, required: i.required });
    const same: [string, PropInfo, PropInfo][] = [...a].filter(([p]) => b.has(p)).map(([p, i]) => [p, i, b.get(p) as PropInfo]);
    for (const x of renames) same.push([x.to, a.get(x.from) as PropInfo, b.get(x.to) as PropInfo]);
    for (const [p, i, j] of same) for (const v of i.enum) if (!j.enum.includes(v)) changes.push({ kind: 'prop-enum-value-removed', component: c.name, prop: p, value: v });
    const evA = new Set(c.events.map((e) => e.name));
    const evB = new Set(n.events.map((e) => e.name));
    for (const e of evA) if (!evB.has(e)) changes.push({ kind: 'event-removed', component: c.name, event: e });
    for (const e of evB) if (!evA.has(e)) changes.push({ kind: 'event-added', component: c.name, event: e });
  }
  return changes;
}
