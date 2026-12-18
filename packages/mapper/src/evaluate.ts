// Evaluation: compare a mapping with hand-labelled ground truth. Pure; the harness lives in scripts/eval.ts.
import type { ComponentMapping, Scalar } from './types';

export interface LabelledCase {
  readonly id: string;
  readonly spec: string;
  readonly resource: string;
  readonly component: string;
  readonly split: 'tune' | 'held-out';
  readonly bindings: readonly { readonly target: string; readonly sources: readonly string[]; readonly enum?: Readonly<Record<string, Scalar>> }[];
  readonly events: readonly { readonly event: string; readonly action: string }[];
  /** Targets and events that must stay unbound. */
  readonly unbound: readonly string[];
}

export interface Score {
  /** Bindings + event bindings the mapper produced. */
  readonly predicted: number;
  /** Labelled bindings + event bindings. */
  readonly expected: number;
  readonly correct: number;
  /** Correct bindings that still fall below the review threshold. */
  readonly needsReview: number;
  readonly errors: readonly string[];
}

function sameMap(a: Readonly<Record<string, Scalar>>, b: Readonly<Record<string, Scalar>>): boolean {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

export function score(mapping: ComponentMapping, label: LabelledCase): Score {
  const errors: string[] = [];
  let correct = 0;
  let needsReview = 0;
  const review = new Set(mapping.review);
  const want = new Map(label.bindings.map((b) => [b.target, b]));
  for (const b of mapping.bindings) {
    const w = want.get(b.target);
    if (!w) {
      errors.push(`extra ${b.target} ← ${b.source}`);
      continue;
    }
    if (!w.sources.includes(b.source)) {
      errors.push(`wrong ${b.target} ← ${b.source} (want ${w.sources.join(' | ')})`);
      continue;
    }
    if (w.enum) {
      const got = b.transform?.kind === 'enum' ? b.transform.map : undefined;
      if (!got || !sameMap(got, w.enum)) {
        errors.push(`wrong enum map ${b.target}: ${JSON.stringify(got ?? null)}`);
        continue;
      }
    }
    correct++;
    if (review.has(b.target)) needsReview++;
  }
  for (const w of label.bindings) if (!mapping.bindings.some((b) => b.target === w.target)) errors.push(`missing ${w.target} ← ${w.sources.join(' | ')}`);

  const wantE = new Map(label.events.map((e) => [e.event, e.action]));
  for (const e of mapping.events) {
    const w = wantE.get(e.event);
    if (w === e.action) {
      correct++;
      if (review.has(e.event)) needsReview++;
    } else errors.push(w ? `wrong ${e.event} → ${e.action} (want ${w})` : `extra ${e.event} → ${e.action}`);
  }
  for (const [event, action] of wantE) if (!mapping.events.some((e) => e.event === event)) errors.push(`missing ${event} → ${action}`);

  return {
    predicted: mapping.bindings.length + mapping.events.length,
    expected: label.bindings.length + label.events.length,
    correct,
    needsReview,
    errors,
  };
}

export interface Totals {
  readonly predicted: number;
  readonly expected: number;
  readonly correct: number;
  readonly needsReview: number;
  readonly precision: number;
  readonly recall: number;
}

export function total(scores: readonly Score[]): Totals {
  const sum = (k: 'predicted' | 'expected' | 'correct' | 'needsReview') => scores.reduce((n, s) => n + s[k], 0);
  const predicted = sum('predicted');
  const expected = sum('expected');
  const correct = sum('correct');
  return {
    predicted,
    expected,
    correct,
    needsReview: sum('needsReview'),
    precision: predicted === 0 ? 1 : correct / predicted,
    recall: expected === 0 ? 1 : correct / expected,
  };
}
