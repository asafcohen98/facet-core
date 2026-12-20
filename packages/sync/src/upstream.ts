// Sync one upstream: diff the last synced spec and component contracts against the new ones, re-map
// the affected pairs, and decide per element whether a new version is published automatically or
// the previous one keeps serving while a person reviews. Pure: files in, files out.
import type { ContractsFile } from '@facet/contracts';
import { REVIEW_THRESHOLD, type ComponentMapping, type MappingFile } from '@facet/mapper';
import type { ManifestInput } from '@facet/runtime';
import type { ApiModel } from '@facet/spec-parser';
import { diffContracts, diffSpecs, type Change } from './diff';
import { describe, syncPair, type PairOutcome, type ReviewItem } from './sync';

export interface SyncInput {
  readonly specBefore: ApiModel;
  readonly specAfter: ApiModel;
  readonly contractsBefore: ContractsFile;
  readonly contractsAfter: ContractsFile;
  /** The mapping file currently served. */
  readonly mapping: MappingFile;
  /** The approved manifests, as stored (JSON). */
  readonly manifests: readonly ManifestInput[];
  /** ISO date for changelog entries. */
  readonly date: string;
}

export interface ElementOutcome {
  readonly element: string;
  readonly resource: string;
  readonly from: string;
  /** Equal to `from` when the element did not change. */
  readonly to: string;
  readonly manifest: ManifestInput;
  /** The element's mappings as they served at `from`, to archive when `to` differs. */
  readonly previous: readonly ComponentMapping[];
  readonly changelog: readonly string[];
  readonly renames: readonly { from: string; to: string }[];
}

export interface SyncResult {
  readonly changes: readonly Change[];
  readonly pairs: readonly PairOutcome[];
  readonly elements: readonly ElementOutcome[];
  /** The mapping file to serve from now on. */
  readonly mapping: MappingFile;
  readonly reviews: readonly ReviewItem[];
  /** `published`: every change went live; `review`: something waits for a person; `unchanged`: nothing to do. */
  readonly status: 'unchanged' | 'published' | 'review';
}

const NOTE_MAX = 500;
const pairKey = (m: { resource: string; component: string }) => `${m.resource}:${m.component}`;

function bumpMinor(v: string): string {
  const [major = '0', minor = '0'] = v.split('.');
  return `${major}.${Number(minor) + 1}.0`;
}

/** Renames field paths in the parts of a manifest that name fields (`fields[].path`, render rules' `field`/`path`). */
function renameFields(value: unknown, renames: ReadonlyMap<string, string>, key?: string): unknown {
  if (Array.isArray(value)) return value.map((v) => renameFields(v, renames, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, renameFields(v, renames, k)]));
  }
  if (typeof value === 'string' && (key === 'path' || key === 'field')) {
    for (const [from, to] of renames) {
      if (value === from) return to;
      if (value.startsWith(`${from}.`)) return `${to}${value.slice(from.length)}`;
    }
  }
  return value;
}

function clip(lines: readonly string[]): string {
  const s = lines.join('; ');
  return s.length <= NOTE_MAX ? s : `${s.slice(0, NOTE_MAX - 1)}…`;
}

export function syncUpstream(input: SyncInput): SyncResult {
  const changes = [...diffSpecs(input.specBefore, input.specAfter), ...diffContracts(input.contractsBefore, input.contractsAfter)];
  const resources = new Map(input.specAfter.resources.map((r) => [r.id, r]));
  const components = new Map(input.contractsAfter.components.map((c) => [c.name, c]));

  const pairs = input.mapping.mappings.map((m) => syncPair(m, changes, resources.get(m.resource), components.get(m.component)));
  const reviews: ReviewItem[] = pairs.flatMap((p) => p.reviews);
  for (const c of changes) {
    if (c.kind === 'field-added') {
      reviews.push({ kind: 'classify', pair: c.resource, target: c.field, reason: `New field \`${c.field}\` on ${c.resource}: hidden from every element until it is classified.`, change: c });
    }
  }

  const elements: ElementOutcome[] = input.manifests.map((m) => {
    const resource = m.resource;
    const mine = changes.filter((c) => 'resource' in c && c.resource === resource);
    const myPairs = pairs.filter((p) => p.pair.startsWith(`${resource}:`) && p.status !== 'unchanged');
    const lines = [...new Set([...mine.map(describe), ...myPairs.flatMap((p) => p.changelog)])];
    const renames = mine.flatMap((c) => (c.kind === 'field-renamed' ? [{ from: c.from, to: c.to }] : []));
    const from = m.lifecycle.version;
    const previous = input.mapping.mappings.filter((x) => x.resource === resource);
    // Reviews do not stop the carried-over (rename-only) part from going live, because renames keep the meaning.
    // Only what goes live makes a new version: a published pair, a rename or a new (hidden) field.
    // If everything that changed is waiting for review, the element stays at its version and keeps serving.
    const live = renames.length > 0 || mine.some((c) => c.kind === 'field-added') || myPairs.some((p) => p.status === 'publish');
    if (lines.length === 0 || !live) return { element: m.element, resource, from, to: from, manifest: m, previous, changelog: [], renames: [] };
    const to = bumpMinor(from);
    const held = myPairs.filter((p) => p.status === 'review').map((p) => p.pair);
    const note = clip([...lines, ...(held.length ? [`Waiting for review: ${held.join(', ')} (previous mapping keeps serving)`] : [])]);
    const renamed = renameFields({ fields: m.fields, render: m.render }, new Map(renames.map((r) => [r.from, r.to]))) as Pick<ManifestInput, 'fields' | 'render'>;
    const manifest: ManifestInput = {
      ...m,
      ...renamed,
      lifecycle: {
        ...m.lifecycle,
        version: to,
        changelog: [...m.lifecycle.changelog, { version: to, date: input.date, note, ...(renames.length ? { renames } : {}) }],
      },
    };
    return { element: m.element, resource, from, to, manifest, previous, changelog: lines, renames };
  });

  const byPair = new Map(pairs.map((p) => [p.pair, p]));
  const mapping: MappingFile = {
    ...input.mapping,
    spec: { title: input.specAfter.title, version: input.specAfter.version },
    library: { name: input.contractsAfter.library, version: input.contractsAfter.libraryVersion },
    mappings: input.mapping.mappings.map((m) => byPair.get(pairKey(m))?.kept ?? m),
  };
  const blocking = reviews.filter((r) => r.kind === 'mapping');
  const status = changes.length === 0 ? 'unchanged' : blocking.length ? 'review' : 'published';
  return { changes, pairs, elements, mapping, reviews, status };
}

export { REVIEW_THRESHOLD };
