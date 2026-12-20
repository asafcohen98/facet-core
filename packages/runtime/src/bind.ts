// Binding: turn API records into component props with an approved mapping.json. Deterministic code only:
// no model runs here (principle 1). The runtime depends on the mapping's schema, not on @facet/mapper,
// so no build-time model code can reach an element bundle.
import { z } from 'zod';

const Scalar = z.union([z.string(), z.number(), z.boolean()]);

const Transform = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('enum'), map: z.record(z.string(), Scalar) }),
  z.object({ kind: z.literal('date'), to: z.enum(['iso8601', 'epoch-ms']) }),
  z.object({ kind: z.literal('number-to-label'), bands: z.array(z.object({ min: z.number(), label: z.string() })).min(1) }),
  z.object({ kind: z.literal('to-string') }),
]);
export type Transform = z.infer<typeof Transform>;

const Stage = z.enum(['heuristic', 'model', 'human']);
const PATH = /^[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)*$/;

export const ComponentMappingSchema = z.object({
  resource: z.string(),
  component: z.string(),
  mode: z.enum(['list', 'record']),
  dataProp: z.string().optional(),
  bindings: z.array(
    z.object({
      target: z.string().regex(/^(?:[A-Za-z_$][\w$]*\[\]\.)?[A-Za-z_$][\w$]*$/),
      source: z.string().regex(PATH),
      transform: Transform.optional(),
      confidence: z.number().min(0).max(1),
      stage: Stage,
      reasons: z.array(z.string()),
    }),
  ),
  events: z.array(
    z.object({
      event: z.string(),
      action: z.string(),
      args: z.array(z.object({ param: z.string(), source: z.string().regex(PATH) })),
      confidence: z.number().min(0).max(1),
      stage: Stage,
      reasons: z.array(z.string()),
    }),
  ),
  unbound: z.object({
    targets: z.array(z.object({ target: z.string(), required: z.boolean() })),
    events: z.array(z.string()),
  }),
  review: z.array(z.string()),
});
export type ComponentMapping = z.infer<typeof ComponentMappingSchema>;

export const MappingFileSchema = z.object({
  version: z.literal(1),
  spec: z.object({ title: z.string(), version: z.string() }),
  library: z.object({ name: z.string(), version: z.string() }),
  mappings: z.array(ComponentMappingSchema),
});
export type MappingFile = z.infer<typeof MappingFileSchema>;

export function parseMapping(doc: unknown): MappingFile {
  return MappingFileSchema.parse(doc);
}

/** An element's mappings as they were published at one version (written by sync when it publishes the next, M4b). */
export const ArchivedMappingSchema = z.strictObject({
  version: z.literal(1),
  element: z.string().min(1).max(200),
  elementVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  spec: z.object({ title: z.string(), version: z.string() }),
  library: z.object({ name: z.string(), version: z.string() }),
  mappings: z.array(ComponentMappingSchema),
});
export type ArchivedMapping = z.infer<typeof ArchivedMappingSchema>;

/** Read a dot path; own properties only (no prototype walk), so `__proto__`-style paths read nothing. */
export function readPath(record: unknown, path: string): unknown {
  let cur: unknown = record;
  for (const key of path.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/**
 * Apply one transform. Anything that does not fit (an enum value the mapping does not know, a date that
 * does not parse) becomes `undefined`, which components render as empty: never a guessed value.
 */
export function applyTransform(value: unknown, t: Transform | undefined): unknown {
  if (value === undefined || value === null) return undefined;
  if (!t) return typeof value === 'object' ? undefined : value; // API data is data: only scalars reach props
  switch (t.kind) {
    case 'enum':
      return typeof value === 'string' && Object.hasOwn(t.map, value) ? t.map[value] : undefined;
    case 'date': {
      if (typeof value !== 'string' && typeof value !== 'number') return undefined;
      const ms = typeof value === 'number' ? value : Date.parse(value);
      if (!Number.isFinite(ms)) return undefined;
      return t.to === 'epoch-ms' ? ms : new Date(ms).toISOString();
    }
    case 'number-to-label': {
      if (typeof value !== 'number') return undefined;
      let label: string | undefined;
      for (const b of t.bands) if (value >= b.min) label = b.label;
      return label ?? t.bands[0]?.label;
    }
    case 'to-string':
      return typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
  }
}

/** Props for one record (record mode) or for one item of the data prop (list mode). */
export function bindRecord(record: unknown, mapping: ComponentMapping): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const b of mapping.bindings) {
    const key = b.target.includes('[].') ? b.target.slice(b.target.indexOf('[].') + 3) : b.target;
    const v = applyTransform(readPath(record, b.source), b.transform);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** Props for a list-mode component: `{ [dataProp]: items }`. */
export function bindList(records: readonly unknown[], mapping: ComponentMapping): Record<string, unknown> {
  if (mapping.mode !== 'list' || !mapping.dataProp) throw new Error(`${mapping.component} is not a list mapping`);
  return { [mapping.dataProp]: records.map((r) => bindRecord(r, mapping)) };
}
