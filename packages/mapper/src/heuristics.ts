// Stage 1: deterministic heuristics. Name similarity, description similarity, type compatibility and
// enum overlap, from the spec schema and the component contract only.
import type { ComponentContract, Prop, PropType } from '@facet/contracts';
import type { Action, Field, Resource } from '@facet/spec-parser';
import { matchBoolean, matchEnums, type EnumMatch } from './enum';
import { dice, idf, tokens, weightedCosine } from './text';
import { REVIEW_THRESHOLD, type Binding, type ComponentMapping, type EventBinding, type Transform } from './types';

export interface HeuristicOptions {
  /** Fold synonyms (`device` ≈ `host`). Default true. */
  readonly synonyms?: boolean;
  /** Compare descriptions, not only names. Default true. */
  readonly descriptions?: boolean;
  /** Pairs scoring below this are not bound. */
  readonly minScore?: number;
}

/** A prop that data can be bound to. */
export interface Target {
  /** `rows[].name` in list mode, `name` in record mode. */
  readonly path: string;
  readonly prop: Prop;
}

export interface Shape {
  readonly mode: 'list' | 'record';
  readonly dataProp?: string;
  readonly targets: readonly Target[];
}

/** Bindable scalar types. */
function isScalar(t: PropType): boolean {
  return t.kind === 'string' || t.kind === 'number' || t.kind === 'boolean';
}

/** How data reaches a component: through an array-of-objects prop (list) or straight into scalar props (record). */
export function shapeOf(contract: ComponentContract): Shape {
  const arrays = contract.props.filter((p) => p.type.kind === 'array' && p.type.items.kind === 'object');
  const data = arrays.find((p) => p.required) ?? arrays[0];
  if (data && data.type.kind === 'array' && data.type.items.kind === 'object') {
    const targets = data.type.items.props.filter((p) => isScalar(p.type)).map((p) => ({ path: `${data.name}[].${p.name}`, prop: p }));
    return { mode: 'list', dataProp: data.name, targets };
  }
  return { mode: 'record', targets: contract.props.filter((p) => isScalar(p.type)).map((p) => ({ path: p.name, prop: p })) };
}

/** Fields a component may receive. Secret-looking fields are never bound. */
export function sourceFields(resource: Resource, mode: 'list' | 'record'): readonly Field[] {
  const fields = mode === 'list' ? (resource.listFields ?? resource.fields) : resource.fields;
  return fields.filter((f) => !f.sensitive && f.type !== 'object' && f.type !== 'array');
}

interface Compat {
  readonly factor: number;
  /** Name evidence found by the type check itself (an enum value named like the prop). */
  readonly nameHint?: number;
  readonly transform?: Transform;
  readonly reason: string;
}

const TEMPORAL = new Set(['time', 'seen', 'created', 'updated', 'modified', 'last']);

function isTemporal(prop: Prop): boolean {
  const ts = tokens(`${prop.name} ${prop.description ?? ''}`);
  return ts.some((t) => TEMPORAL.has(t)) || /iso\s*8601/i.test(prop.description ?? '');
}

function isDateField(f: Field): boolean {
  return f.format === 'date-time' || f.format === 'date' || f.kind === 'time' || f.kind === 'date';
}

function enumFactor(m: EnumMatch): number {
  return (0.4 + 0.6 * m.quality) * (m.complete ? 1 : 0.7);
}

/** Can this field feed this prop, and with which transform? */
export function compat(f: Field, prop: Prop): Compat | undefined {
  const t = prop.type;
  const numeric = f.type === 'integer' || f.type === 'number';
  const stringEnum = f.type === 'string' && f.enum && f.enum.every((v) => typeof v === 'string') ? (f.enum as string[]) : undefined;

  if (t.kind === 'string' && !t.enum) {
    if (f.type === 'string') {
      if (isDateField(f)) {
        return isTemporal(prop)
          ? { factor: 1, transform: { kind: 'date', to: 'iso8601' }, reason: 'date → time prop' }
          : { factor: 0.6, reason: 'date shown as text' };
      }
      if (isTemporal(prop) && !stringEnum) return { factor: 0.85, reason: 'text → time prop (no date format)' };
      return stringEnum ? { factor: 0.85, reason: 'enum shown as text' } : { factor: 1, reason: 'text → text' };
    }
    if (numeric) return { factor: 0.5, transform: { kind: 'to-string' }, reason: 'number shown as text' };
    if (f.type === 'boolean') return { factor: 0.3, transform: { kind: 'to-string' }, reason: 'boolean shown as text' };
    return undefined;
  }
  if (t.kind === 'string' && t.enum) {
    if (stringEnum) {
      const m = matchEnums({ values: stringEnum, description: f.description }, { values: t.enum, description: prop.description });
      return m ? { factor: enumFactor(m), transform: { kind: 'enum', map: m.map }, reason: `enum map: ${m.reasons.join(', ')}` } : undefined;
    }
    if (numeric && f.minimum !== undefined && f.maximum !== undefined && t.enum.length > 1) {
      const step = (f.maximum - f.minimum) / t.enum.length;
      const bands = t.enum.map((label, i) => ({ min: Math.round(f.minimum as number + i * step), label }));
      return { factor: 0.4, transform: { kind: 'number-to-label', bands }, reason: 'number bucketed into labels (even bands)' };
    }
    return undefined;
  }
  if (t.kind === 'number' && !t.enum) {
    if (numeric) return { factor: 1, reason: 'number → number' };
    if (f.type === 'string' && isDateField(f) && isTemporal(prop)) {
      return { factor: 0.8, transform: { kind: 'date', to: 'epoch-ms' }, reason: 'date → epoch milliseconds' };
    }
    return undefined;
  }
  if (t.kind === 'boolean') {
    if (f.type === 'boolean') return { factor: 1, reason: 'boolean → boolean' };
    if (stringEnum) {
      const m = matchBoolean({ values: stringEnum }, prop);
      return m ? { factor: m.quality, nameHint: 1, transform: { kind: 'enum', map: m.map }, reason: `enum → boolean: ${m.reasons.join(', ')}` } : undefined;
    }
  }
  return undefined;
}

interface Candidate {
  readonly target: Target;
  readonly field: Field;
  readonly score: number;
  readonly nameSim: number;
  readonly descSim: number;
  readonly compat: Compat;
}

const round = (n: number) => Math.round(n * 100) / 100;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/** Score → confidence. A score of 0.55 or more is as sure as stage 1 gets; a close runner-up costs confidence. */
function confidence(score: number, runnerUp: number): number {
  const ambiguity = score > 0 ? runnerUp / score : 1;
  return round(clamp01(score / 0.55) * (1 - 0.5 * ambiguity * ambiguity));
}

export function scorePairs(resource: Resource, contract: ComponentContract, opts: HeuristicOptions = {}): { shape: Shape; candidates: Candidate[] } {
  const synonyms = opts.synonyms ?? true;
  const useDesc = opts.descriptions ?? true;
  const shape = shapeOf(contract);
  const fields = sourceFields(resource, shape.mode);

  const tName = (s: string) => tokens(s, { synonyms });
  const tProse = (s: string) => tokens(s, { synonyms, prose: true });
  const targetDoc = (t: Target) => tProse(`${t.prop.name} ${useDesc ? (t.prop.description ?? '') : ''}`);
  const fieldDoc = (f: Field) => tProse(`${f.path} ${useDesc ? (f.description ?? '') : ''}`);
  const weight = idf([...shape.targets.map(targetDoc), ...fields.map(fieldDoc)]);

  const candidates: Candidate[] = [];
  for (const target of shape.targets) {
    for (const field of fields) {
      const c = compat(field, target.prop);
      if (!c) continue;
      const nameSim = Math.max(dice(tName(target.prop.name), tName(field.path)), c.nameHint ?? 0);
      const descSim = weightedCosine(targetDoc(target), fieldDoc(field), weight);
      const score = c.factor * (0.5 * nameSim + 0.5 * descSim);
      if (score > 0) candidates.push({ target, field, score, nameSim, descSim, compat: c });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.field.path.localeCompare(b.field.path));
  return { shape, candidates };
}

/** Stage 1: map one resource onto one component, deterministically. */
export function mapHeuristic(resource: Resource, contract: ComponentContract, opts: HeuristicOptions = {}): ComponentMapping {
  const minScore = opts.minScore ?? 0.2;
  const { shape, candidates } = scorePairs(resource, contract, opts);

  // Greedy one-to-one assignment, best pairs first.
  const bindings: Binding[] = [];
  const usedT = new Set<string>();
  const usedF = new Set<string>();
  for (const c of candidates) {
    if (c.score < minScore) break;
    if (usedT.has(c.target.path) || usedF.has(c.field.path)) continue;
    usedT.add(c.target.path);
    usedF.add(c.field.path);
    const runnerUp = candidates.find((o) => o !== c && o.target.path === c.target.path && !usedF.has(o.field.path))?.score ?? 0;
    bindings.push({
      target: c.target.path,
      source: c.field.path,
      ...(c.compat.transform ? { transform: c.compat.transform } : {}),
      confidence: confidence(c.score, runnerUp),
      stage: 'heuristic',
      reasons: [`name ${round(c.nameSim)}`, `description ${round(c.descSim)}`, c.compat.reason, ...(runnerUp ? [`runner-up ${round(runnerUp)}`] : [])],
    });
  }

  const events = mapEvents(resource, contract, shape, bindings);
  return assemble(resource, contract, shape, bindings, events);
}

export function assemble(
  resource: Resource,
  contract: ComponentContract,
  shape: Shape,
  bindings: readonly Binding[],
  events: readonly EventBinding[],
): ComponentMapping {
  const bound = new Set(bindings.map((b) => b.target));
  const boundEvents = new Set(events.map((e) => e.event));
  const order = new Map(shape.targets.map((t, i) => [t.path, i]));
  return {
    resource: resource.id,
    component: contract.name,
    mode: shape.mode,
    ...(shape.dataProp ? { dataProp: shape.dataProp } : {}),
    bindings: [...bindings].sort((a, b) => (order.get(a.target) ?? 0) - (order.get(b.target) ?? 0)),
    events: [...events].sort((a, b) => a.event.localeCompare(b.event)),
    unbound: {
      targets: shape.targets.filter((t) => !bound.has(t.path)).map((t) => ({ target: t.path, required: t.prop.required })),
      events: contract.events.filter((e) => !boundEvents.has(e.name)).map((e) => e.name),
    },
    review: [
      ...bindings.filter((b) => b.confidence < REVIEW_THRESHOLD).map((b) => b.target),
      ...events.filter((e) => e.confidence < REVIEW_THRESHOLD).map((e) => e.event),
    ],
  };
}

/** Event → action. Only item actions bind to events; collection actions need forms (M5). */
export function mapEvents(resource: Resource, contract: ComponentContract, shape: Shape, bindings: readonly Binding[]): EventBinding[] {
  const idField = resource.idField;
  if (!idField) return [];
  const actionDoc = (a: Action) => tokens(`${a.verb} ${a.label} ${a.summary ?? ''} ${a.description ?? ''}`, { prose: true });
  const eventDoc = (name: string, description?: string) => tokens(`${name.replace(/^on(?=[A-Z])/, '')} ${description ?? ''}`, { prose: true });
  const actions = resource.actions.filter((a) => a.scope === 'item');
  const weight = idf([...actions.map(actionDoc), ...contract.events.map((e) => eventDoc(e.name, e.description))]);

  type Pair = { event: string; action: Action; score: number; args: EventBinding['args']; reasons: string[] };
  const pairs: Pair[] = [];
  for (const e of contract.events) {
    // Which record id the event carries.
    let args: EventBinding['args'] | undefined;
    if (shape.mode === 'record' && e.params.length === 0) args = [{ param: '(record)', source: idField }];
    for (const p of e.params) {
      if (p.type.kind !== 'string' && p.type.kind !== 'number') continue;
      const viaBinding = bindings.find((b) => b.source === idField && b.target.split('.').at(-1) === p.name);
      if (viaBinding || tokens(p.name).join(' ') === 'id') {
        args = [{ param: p.name, source: idField }];
        break;
      }
    }
    if (!args) continue;
    const compatible = actions;
    const verb = tokens(e.name.replace(/^on(?=[A-Z])/, ''), { synonyms: false })[0] ?? '';
    for (const a of compatible) {
      const doc = actionDoc(a);
      const verbSim = tokens(a.verb, { synonyms: false }).includes(verb) ? 1 : doc.includes(verb) ? 0.7 : 0;
      const descSim = weightedCosine(eventDoc(e.name, e.description), doc, weight);
      let score = 0.6 * verbSim + 0.4 * descSim;
      const reasons = [`verb ${round(verbSim)}`, `description ${round(descSim)}`];
      if (compatible.length === 1 && score < 0.3) {
        score = 0.3;
        reasons.push('only item action on this resource');
      }
      pairs.push({ event: e.name, action: a, score, args, reasons });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const out: EventBinding[] = [];
  const usedE = new Set<string>();
  const usedA = new Set<string>();
  for (const p of pairs) {
    if (p.score < 0.25) break;
    if (usedE.has(p.event) || usedA.has(p.action.operationId)) continue;
    usedE.add(p.event);
    usedA.add(p.action.operationId);
    const runnerUp = pairs.find((o) => o !== p && o.event === p.event && !usedA.has(o.action.operationId))?.score ?? 0;
    out.push({ event: p.event, action: p.action.operationId, args: p.args, confidence: confidence(p.score, runnerUp), stage: 'heuristic', reasons: p.reasons });
  }
  return out;
}
