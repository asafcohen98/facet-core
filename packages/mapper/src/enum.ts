// Enum value maps: which source value becomes which target value. Derived from the schema only
// (value names and the descriptions that document them), never from data.
import type { Scalar } from './types';
import { tokens } from './text';

export interface EnumMatch {
  readonly map: Readonly<Record<string, Scalar>>;
  /** 0–1: how well-supported the map is (exact or documented pairs 1, elimination 0.9, position 0.6). */
  readonly quality: number;
  /** Every source value has a target. */
  readonly complete: boolean;
  readonly reasons: readonly string[];
}

/**
 * Text documenting one enum value inside a description, e.g. for `isolated` in
 * "online: normal network access. isolated: network-contained by Halvard" → "network-contained by Halvard",
 * or for `contained` in '"contained" when the device is cut off' → 'when the device is cut off'.
 */
export function valueNote(description: string | undefined, value: string, all: readonly string[]): string {
  if (!description) return '';
  const others = all.filter((v) => v !== value).map(escape);
  const stop = others.length ? `(?=\\b(?:${others.join('|')})\\b\\s*:|$)` : '$';
  const colon = new RegExp(`\\b${escape(value)}\\b\\s*:\\s*([\\s\\S]*?)${stop}`, 'i').exec(description);
  if (colon?.[1]) return colon[1];
  // Inline mentions: the text after this value up to the next mention of any value ("sev1 (most urgent) to sev5 (info)").
  const any = new RegExp(`["']?\\b(${all.map(escape).join('|')})\\b["']?`, 'gi');
  const hits = [...description.matchAll(any)];
  const i = hits.findIndex((h) => h[1]?.toLowerCase() === value.toLowerCase());
  const hit = hits[i];
  if (!hit || hit.index === undefined) return '';
  const end = hits[i + 1]?.index ?? description.length;
  const sentenceEnd = description.slice(hit.index).search(/[.;](\s|$)/);
  const stopAt = sentenceEnd >= 0 ? Math.min(end, hit.index + sentenceEnd) : end;
  return description.slice(hit.index + hit[0].length, stopAt);
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canon(v: string): string {
  return tokens(v).join(' ');
}

/** Does `text` mention value `v` (by its canonical tokens)? */
function mentions(text: string, v: string): boolean {
  const want = tokens(v);
  if (want.length === 0) return false;
  const have = new Set(tokens(text, { prose: true }));
  return want.every((t) => have.has(t));
}

export function matchEnums(
  source: { readonly values: readonly string[]; readonly description?: string | undefined },
  target: { readonly values: readonly string[]; readonly description?: string | undefined },
): EnumMatch | undefined {
  const map: Record<string, Scalar> = {};
  const reasons: string[] = [];
  const usedT = new Set<string>();
  let score = 0;

  const pair = (s: string, t: string, weight: number, why: string) => {
    map[s] = t;
    usedT.add(t);
    score += weight;
    reasons.push(`${s}→${t} (${why})`);
  };

  // 1. Same value (after synonyms).
  for (const s of source.values) {
    const t = target.values.find((t) => !usedT.has(t) && canon(t) === canon(s));
    if (t !== undefined) pair(s, t, 1, 'same value');
  }
  // 2. Documented: the source value's note names the target value, or the target value's note names the source.
  for (const s of source.values) {
    if (s in map) continue;
    const sNote = valueNote(source.description, s, source.values);
    const t = target.values.find(
      (t) => !usedT.has(t) && (mentions(sNote, t) || mentions(valueNote(target.description, t, target.values), s)),
    );
    if (t !== undefined) pair(s, t, 1, 'documented');
  }
  // 3. Elimination: one value left on each side.
  const leftS = source.values.filter((s) => !(s in map));
  const leftT = target.values.filter((t) => !usedT.has(t));
  const lastS = leftS[0];
  const lastT = leftT[0];
  if (leftS.length === 1 && leftT.length === 1 && lastS !== undefined && lastT !== undefined && Object.keys(map).length > 0) {
    pair(lastS, lastT, 0.9, 'only value left');
  } else if (leftS.length > 1 && leftS.length === leftT.length) {
    // 4. Position: as many values left on each side and no other evidence; both lists are taken in declared order.
    leftS.forEach((s, i) => pair(s, leftT[i] as string, 0.6, 'same position'));
  }

  const mapped = Object.keys(map).length;
  // A map that leaves most source values without a target would mostly render "not available": no match.
  if (mapped === 0 || mapped / source.values.length < 0.5) return undefined;
  return {
    map,
    quality: score / source.values.length,
    complete: mapped === source.values.length,
    reasons,
  };
}

/**
 * Enum → boolean: true for the value named like the target prop (`open` → `open: true`), false for the rest.
 * Only when exactly one value matches the prop name.
 */
export function matchBoolean(
  source: { readonly values: readonly string[] },
  prop: { readonly name: string },
): EnumMatch | undefined {
  const name = canon(prop.name.replace(/^(?:is|has)(?=[A-Z])/, ''));
  const hits = source.values.filter((v) => canon(v) === name);
  const hit = hits[0];
  if (hits.length !== 1 || hit === undefined) return undefined;
  const map: Record<string, Scalar> = {};
  for (const v of source.values) map[v] = v === hit;
  return { map, quality: 0.9, complete: true, reasons: [`${hit}→true, others→false (value named like the prop)`] };
}
