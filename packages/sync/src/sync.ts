// Decide what a contract change means for one resource→component mapping: carry renames over,
// re-run the mapper on affected bindings only, and either publish a new version automatically or open
// a review item and keep serving the previous version.
import type { ComponentContract, Prop } from '@facet/contracts';
import { compat, mapHeuristic, shapeOf, REVIEW_THRESHOLD, type Binding, type ComponentMapping, type EventBinding } from '@facet/mapper';
import type { Resource } from '@facet/spec-parser';
import type { Change } from './diff';

export interface ReviewItem {
  /**
   * `mapping`: a binding lost its meaning; the pair keeps serving its previous mapping until approved.
   * `classify`: a new field waits for a classification; it stays hidden meanwhile (does not block).
   */
  readonly kind: 'mapping' | 'classify';
  /** `resource:Component`, or the resource id for `classify`. */
  readonly pair: string;
  /** What a person must look at, in plain words. */
  readonly reason: string;
  readonly target?: string;
  readonly change?: Change;
}

export interface PairOutcome {
  readonly pair: string;
  readonly status: 'unchanged' | 'publish' | 'review';
  /** The mapping to publish (status `publish`) or to review (status `review`). */
  readonly mapping: ComponentMapping;
  readonly reviews: readonly ReviewItem[];
  readonly changelog: readonly string[];
  /** Source field renames in this step, new path → old path (for the gateway's compatibility layer). */
  readonly renames: Readonly<Record<string, string>>;
  /**
   * What serves while a review is open: the previous mapping with only renames carried over
   * (a rename keeps the meaning, so this is always safe). Equals `mapping` when nothing needs review.
   */
  readonly kept: ComponentMapping;
}

/** The previous mapping with field and prop renames applied, nothing else. */
export function translate(old: ComponentMapping, fieldRename: ReadonlyMap<string, string>, propRename: ReadonlyMap<string, string>): ComponentMapping {
  const f = (x: string) => fieldRename.get(x) ?? x;
  const p = (x: string) => propRename.get(x) ?? x;
  return {
    ...old,
    bindings: old.bindings.map((b) => ({ ...b, source: f(b.source), target: p(b.target) })),
    events: old.events.map((e) => ({ ...e, args: e.args.map((a) => ({ ...a, source: f(a.source) })) })),
    unbound: { ...old.unbound, targets: old.unbound.targets.map((t) => ({ ...t, target: p(t.target) })) },
    review: old.review.map(p),
  };
}

const pairKey = (m: { resource: string; component: string }) => `${m.resource}:${m.component}`;

export function describe(c: Change): string {
  switch (c.kind) {
    case 'field-added': return `API: new field \`${c.field}\` on ${c.resource}`;
    case 'field-removed': return `API: field \`${c.field}\` removed from ${c.resource}`;
    case 'field-renamed': return `API: field \`${c.from}\` renamed to \`${c.to}\` on ${c.resource}`;
    case 'type-changed': return `API: field \`${c.field}\` changed type ${c.from} → ${c.to}`;
    case 'enum-value-added': return `API: \`${c.field}\` gained the value "${c.value}"`;
    case 'enum-value-removed': return `API: \`${c.field}\` lost the value "${c.value}"`;
    case 'action-added': return `API: new action ${c.action} on ${c.resource}`;
    case 'action-removed': return `API: action ${c.action} removed from ${c.resource}`;
    case 'resource-removed': return `API: ${c.resource} removed`;
    case 'prop-added': return `Component ${c.component}: new prop \`${c.prop}\``;
    case 'prop-removed': return `Component ${c.component}: prop \`${c.prop}\` removed`;
    case 'prop-renamed': return `Component ${c.component}: prop \`${c.from}\` renamed to \`${c.to}\``;
    case 'prop-enum-value-removed': return `Component ${c.component}: \`${c.prop}\` no longer accepts "${c.value}"`;
    case 'event-added': return `Component ${c.component}: new event ${c.event}`;
    case 'event-removed': return `Component ${c.component}: event ${c.event} removed`;
    case 'component-removed': return `Component ${c.component} removed`;
  }
}

function relevant(m: ComponentMapping, c: Change): boolean {
  return 'resource' in c ? c.resource === m.resource : c.component === m.component;
}

/**
 * Sync one mapping against the changes. `resource` and `contract` are the NEW versions.
 * Never touches a binding no change refers to.
 */
export function syncPair(old: ComponentMapping, changes: readonly Change[], resource: Resource | undefined, contract: ComponentContract | undefined): PairOutcome {
  const pair = pairKey(old);
  const mine = changes.filter((c) => relevant(old, c));
  if (mine.length === 0) return { pair, status: 'unchanged', mapping: old, reviews: [], changelog: [], renames: {}, kept: old };
  const changelog = mine.map(describe);
  const reviews: ReviewItem[] = [];
  if (!resource || !contract) {
    const c = mine.find((x) => x.kind === 'resource-removed' || x.kind === 'component-removed');
    return { pair, status: 'review', mapping: old, reviews: [{ kind: 'mapping', pair, reason: c ? describe(c) : 'resource or component missing', ...(c ? { change: c } : {}) }], changelog, renames: {}, kept: old };
  }

  const fieldRename = new Map<string, string>(); // old → new
  const propRename = new Map<string, string>();
  for (const c of mine) {
    if (c.kind === 'field-renamed') fieldRename.set(c.from, c.to);
    if (c.kind === 'prop-renamed') propRename.set(c.from, c.to);
  }
  const renames: Record<string, string> = {};
  for (const [from, to] of fieldRename) renames[to] = from;

  const shape = shapeOf(contract);
  const props = new Map<string, Prop>([...contract.props.map((q) => [q.name, q] as const), ...shape.targets.map((t) => [t.path, t.prop] as const)]);
  const fields = new Map([...resource.fields, ...(resource.listFields ?? [])].map((f) => [f.path, f]));
  const remapped = mapHeuristic(resource, contract);
  const fresh = new Map(remapped.bindings.map((b) => [b.target, b]));

  const bindings: Binding[] = [];
  for (const b of old.bindings) {
    const target = propRename.get(b.target) ?? b.target;
    const source = fieldRename.get(b.source) ?? b.source;
    const touched = mine.filter(
      (c) =>
        ('field' in c && c.field === source) ||
        (c.kind === 'field-renamed' && c.from === b.source) ||
        (c.kind === 'field-removed' && c.field === b.source) ||
        (c.kind === 'prop-renamed' && c.from === b.target) ||
        (c.kind === 'prop-removed' && c.prop === b.target) ||
        (c.kind === 'prop-enum-value-removed' && c.prop === target),
    );
    const carried: Binding = { ...b, target, source };
    if (touched.length === 0) {
      bindings.push(carried);
      continue;
    }
    const why = touched.map(describe).join('; ');
    const field = fields.get(source);
    const prop = props.get(target);
    const onlyRenames = touched.every((c) => c.kind === 'field-renamed' || c.kind === 'prop-renamed');
    if (field && prop && onlyRenames && compat(field, prop)) {
      // A rename keeps the meaning: carry the binding over, re-checked for type, at the rename's confidence.
      const sim = Math.min(...touched.map((c) => ('similarity' in c ? c.similarity : 1)));
      const agrees = fresh.get(target)?.source === source;
      const confidence = Math.round((agrees ? Math.max(b.confidence, sim) : Math.min(b.confidence, sim)) * 100) / 100;
      bindings.push({ ...carried, confidence, reasons: [...b.reasons, `carried over: ${why}`] });
      if (confidence < REVIEW_THRESHOLD) reviews.push({ kind: 'mapping', pair, target, reason: `${target} ← ${source}: the rename was detected with low confidence`, change: touched[0] as Change });
      continue;
    }
    // The meaning may have changed (field or prop removed, type changed, enum values changed): a person decides.
    // The proposal carries the mapper's fresh suggestion for this target, if it has one.
    const r = fresh.get(target);
    const suggestion = r && !bindings.some((x) => x.source === r.source) && !old.bindings.some((x) => x !== b && x.source === r.source) ? r : undefined;
    const keepable = field && prop && !touched.some((c) => c.kind === 'field-removed' || c.kind === 'prop-removed' || c.kind === 'type-changed');
    if (suggestion) bindings.push({ ...suggestion, stage: 'heuristic', reasons: [...suggestion.reasons, `suggested after: ${why}`] });
    else if (keepable) bindings.push(carried);
    reviews.push({
      kind: 'mapping',
      pair,
      target,
      reason: `${b.target} ← ${b.source}: ${why}. ${suggestion ? `Suggested: ${suggestion.source} (${Math.round(suggestion.confidence * 100)}%).` : keepable ? 'Proposed: keep this binding for the values that remain.' : 'No suggestion.'} The previous version keeps serving until approved.`,
      change: touched[0] as Change,
    });
  }

  // Events: an action or event that disappeared needs a person.
  const events: EventBinding[] = [];
  for (const e of old.events) {
    const gone = mine.find((c) => (c.kind === 'action-removed' && c.action === e.action) || (c.kind === 'event-removed' && c.event === e.event));
    if (gone) reviews.push({ kind: 'mapping', pair, target: e.event, reason: describe(gone), change: gone });
    else events.push({ ...e, args: e.args.map((a) => ({ ...a, source: fieldRename.get(a.source) ?? a.source })) });
  }

  // New fields are never bound or shown automatically: they wait for classification in the manifest.
  const bound = new Set(bindings.map((b) => b.target));
  const mapping: ComponentMapping = {
    ...old,
    mode: shape.mode,
    ...(shape.mode === 'list' && shape.dataProp ? { dataProp: shape.dataProp } : {}),
    bindings,
    events,
    unbound: {
      targets: shape.targets.filter((t) => !bound.has(t.path)).map((t) => ({ target: t.path, required: t.prop.required })),
      events: contract.events.filter((e) => !events.some((x) => x.event === e.name)).map((e) => e.name),
    },
    review: [...bindings.filter((b) => b.confidence < REVIEW_THRESHOLD).map((b) => b.target), ...events.filter((e) => e.confidence < REVIEW_THRESHOLD).map((e) => e.event)],
  };
  const oldUnbound = new Set(old.unbound.targets.map((t) => propRename.get(t.target) ?? t.target));
  // A required prop that is newly unbound (it lost its data, or the component added it) would break the render.
  for (const t of mapping.unbound.targets.filter((u) => u.required && !oldUnbound.has(u.target))) if (!reviews.some((r) => r.target === t.target)) reviews.push({ kind: 'mapping', pair, target: t.target, reason: `${t.target} is required and has no data` });

  const status = reviews.length ? 'review' : 'publish';
  return { pair, status, mapping, reviews, changelog, renames, kept: status === 'publish' ? mapping : translate(old, fieldRename, propRename) };
}
