// Compatibility layer (principle 7, M4b): an embed pinned to an older element version keeps receiving
// the shape it was built for. Sync records each version's field renames in the manifest changelog; for
// a pinned version, responses are translated back through every rename made since, newest first.
// Only renames are translated: they keep the meaning. Removed fields are never invented.
import type { Manifest } from '@facet/runtime';
import { replaceAt } from './render';

export interface Rename {
  readonly from: string;
  readonly to: string;
}

const SEMVER = /^\d+\.\d+\.\d+$/;

function cmp(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/**
 * Renames to undo for an embed pinned to `pinned`, newest first. `[]` when pinned is current.
 * `undefined` when the element never had that version (the caller refuses the request).
 */
export function renamesSince(manifest: Pick<Manifest, 'lifecycle'>, pinned: string): Rename[] | undefined {
  if (!SEMVER.test(pinned)) return undefined;
  const log = manifest.lifecycle.changelog;
  if (!log.some((c) => c.version === pinned)) return undefined;
  return log
    .filter((c) => cmp(c.version, pinned) > 0 && cmp(c.version, manifest.lifecycle.version) <= 0)
    .sort((a, b) => cmp(b.version, a.version))
    .flatMap((c) => c.renames ?? []);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function getOwn(o: unknown, path: readonly string[]): { found: boolean; value: unknown } {
  let cur = o;
  for (const k of path) {
    if (!isRecord(cur) || !Object.hasOwn(cur, k)) return { found: false, value: undefined };
    cur = cur[k];
  }
  return { found: true, value: cur };
}

function withoutPath(o: unknown, path: readonly string[]): unknown {
  const [head, ...rest] = path;
  if (head === undefined || !isRecord(o) || !Object.hasOwn(o, head)) return o;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (k !== head) Object.defineProperty(copy, k, { value: v, enumerable: true, writable: true, configurable: true });
    else if (rest.length > 0) Object.defineProperty(copy, k, { value: withoutPath(v, rest), enumerable: true, writable: true, configurable: true });
  }
  return copy;
}

/** One record in the pinned version's shape. */
export function toPinnedRecord(record: unknown, renames: readonly Rename[]): unknown {
  let out = record;
  for (const r of renames) {
    const to = r.to.split('.');
    const got = getOwn(out, to);
    if (!got.found) continue;
    out = replaceAt(withoutPath(out, to), r.from.split('.'), got.value);
  }
  return out;
}

/** A list response in the pinned version's shape: the items at `itemsPath` are translated, the envelope stays. */
export function toPinnedList(body: unknown, itemsPath: readonly string[], renames: readonly Rename[]): unknown {
  if (renames.length === 0) return body;
  const items = getOwn(body, itemsPath);
  if (!items.found || !Array.isArray(items.value)) return body;
  return replaceAt(body, itemsPath, items.value.map((x) => toPinnedRecord(x, renames)));
}
