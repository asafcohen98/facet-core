// JSON Schema (OpenAPI 3.0 and 3.1 dialects) → one normalised shape the rest of the parser reads.
// Resolves local $refs (cycle-safe), merges allOf, folds oneOf/anyOf, and unifies the two ways of
// saying "nullable" (3.0 `nullable: true`, 3.1 `type: [x, "null"]` or a `{type: "null"}` variant).

export interface Schema {
  /** First non-null type, if any. */
  readonly type?: string;
  readonly nullable: boolean;
  readonly format?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required: readonly string[];
  readonly items?: Schema;
  readonly title?: string;
  readonly description?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly readOnly: boolean;
  readonly writeOnly: boolean;
  /** The schema refers back to itself (e.g. a group containing groups); expansion stopped here. */
  readonly circular: boolean;
  /** The `$ref` name this came from, e.g. `Host`. */
  readonly refName?: string;
}

type Raw = Record<string, unknown>;

const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const EMPTY: Schema = { nullable: false, required: [], readOnly: false, writeOnly: false, circular: false };

/** Resolves `#/a/b` JSON pointers inside one document. */
export function resolvePointer(doc: unknown, ref: string): unknown {
  if (!ref.startsWith('#')) return undefined;
  const parts = ref
    .slice(1)
    .split('/')
    .filter((p) => p.length > 0)
    .map((p) => decodeURIComponent(p).replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur: unknown = doc;
  for (const p of parts) {
    if (!isObj(cur) && !Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[p];
    if (cur === undefined) return undefined;
  }
  return cur;
}

export class SchemaResolver {
  private readonly cache = new Map<string, Schema>();
  readonly warnings: string[] = [];
  private readonly warned = new Set<string>();

  constructor(private readonly doc: unknown) {}

  warn(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    this.warnings.push(message);
  }

  /** Follows a $ref chain on any object (parameters, request bodies, responses). */
  deref(value: unknown, seen: ReadonlySet<string> = new Set()): unknown {
    if (!isObj(value)) return value;
    const ref = str(value['$ref']);
    if (ref === undefined) return value;
    if (!ref.startsWith('#')) {
      this.warn(`External $ref not supported: ${ref}`);
      return {};
    }
    if (seen.has(ref)) return {};
    const target = resolvePointer(this.doc, ref);
    if (target === undefined) {
      this.warn(`Unresolvable $ref: ${ref}`);
      return {};
    }
    return this.deref(target, new Set([...seen, ref]));
  }

  schema(raw: unknown, stack: readonly string[] = []): Schema {
    if (!isObj(raw)) return EMPTY;
    const ref = str(raw['$ref']);
    if (ref !== undefined) return this.fromRef(ref, raw, stack);
    return this.normalise(raw, stack);
  }

  private fromRef(ref: string, raw: Raw, stack: readonly string[]): Schema {
    const refName = ref.split('/').pop() ?? ref;
    if (!ref.startsWith('#')) {
      this.warn(`External $ref not supported: ${ref}`);
      return { ...EMPTY, refName };
    }
    if (stack.includes(ref)) return { ...EMPTY, type: 'object', circular: true, refName };
    const cached = this.cache.get(ref);
    // 3.1 allows siblings next to $ref (e.g. a description); they override the target's.
    const siblings = Object.keys(raw).filter((k) => k !== '$ref');
    let base = cached;
    if (base === undefined) {
      const target = resolvePointer(this.doc, ref);
      if (target === undefined) {
        this.warn(`Unresolvable $ref: ${ref}`);
        return { ...EMPTY, refName };
      }
      base = { ...this.schema(target, [...stack, ref]), refName };
      // Only cache results that did not hit a cycle placeholder mid-way through this stack.
      if (stack.length === 0) this.cache.set(ref, base);
    }
    if (siblings.length === 0) return base;
    const overlay = this.normalise(Object.fromEntries(siblings.map((k) => [k, raw[k]])), stack);
    return merge(base, overlay, true);
  }

  private normalise(raw: Raw, stack: readonly string[]): Schema {
    // Types: 3.1 arrays, 3.0 strings plus `nullable`.
    const rawType = raw['type'];
    const types = Array.isArray(rawType) ? rawType.filter((t): t is string => typeof t === 'string') : str(rawType) !== undefined ? [rawType as string] : [];
    let nullable = raw['nullable'] === true || types.includes('null');
    const type = types.find((t) => t !== 'null');
    const enumValues = Array.isArray(raw['enum'])
      ? raw['enum'].filter((v): v is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof v))
      : undefined;
    if (Array.isArray(raw['enum']) && raw['enum'].includes(null)) nullable = true;
    const constValue = raw['const'];

    let out: Schema = {
      ...EMPTY,
      ...(type === undefined ? {} : { type }),
      nullable,
      ...(str(raw['format']) === undefined ? {} : { format: str(raw['format']) as string }),
      ...(enumValues === undefined || enumValues.length === 0
        ? ['string', 'number', 'boolean'].includes(typeof constValue)
          ? { enum: [constValue as string | number | boolean] }
          : {}
        : { enum: enumValues }),
      required: Array.isArray(raw['required']) ? raw['required'].filter((r): r is string => typeof r === 'string') : [],
      ...(str(raw['title']) === undefined ? {} : { title: str(raw['title']) as string }),
      ...(str(raw['description']) === undefined ? {} : { description: str(raw['description']) as string }),
      ...minMax(raw),
      readOnly: raw['readOnly'] === true,
      writeOnly: raw['writeOnly'] === true,
    };

    if (isObj(raw['properties'])) {
      const props: Record<string, Schema> = {};
      for (const [k, v] of Object.entries(raw['properties'])) props[k] = this.schema(v, stack);
      out = { ...out, properties: props, ...(out.type === undefined ? { type: 'object' } : {}) };
    }
    if (raw['items'] !== undefined) {
      out = { ...out, items: this.schema(raw['items'], stack), ...(out.type === undefined ? { type: 'array' } : {}) };
    }

    if (Array.isArray(raw['allOf']) && raw['allOf'].length > 0) {
      const parts = raw['allOf'].map((p) => this.schema(p, stack));
      for (const part of parts) out = merge(out, part, false);
      // 3.0 idiom: `nullable: true` next to `allOf: [$ref]` makes the whole thing nullable.
      out = { ...out, nullable: nullable || parts.every((p) => p.nullable) };
    }
    for (const key of ['oneOf', 'anyOf'] as const) {
      const variants = raw[key];
      if (!Array.isArray(variants)) continue;
      const parts = variants.map((v) => this.schema(v, stack));
      const nonNull = parts.filter((p) => !(p.type === 'null' || (p.type === undefined && p.nullable && !p.properties)));
      const withNull = nonNull.length < parts.length || out.nullable;
      if (nonNull.length === 1 && nonNull[0] !== undefined) {
        out = merge(out, nonNull[0], false);
      } else if (nonNull.length > 1) {
        // Union of alternatives: every property becomes optional; scalar unions keep the first type.
        let union: Schema = { ...EMPTY };
        for (const p of nonNull) union = merge(union, { ...p, required: [] }, false);
        out = merge(out, { ...union, required: [] }, false);
      }
      out = { ...out, nullable: withNull };
    }
    if (out.type === undefined && out.nullable && types.length === 1 && types[0] === 'null') {
      out = { ...out, type: 'null' };
    }
    return out;
  }
}

function minMax(raw: Raw): { minimum?: number; maximum?: number } {
  // 3.0: exclusiveMinimum is a boolean modifier; 3.1: a number. Either way we keep the bound.
  const min = num(raw['minimum']) ?? num(raw['exclusiveMinimum']);
  const max = num(raw['maximum']) ?? num(raw['exclusiveMaximum']);
  return { ...(min === undefined ? {} : { minimum: min }), ...(max === undefined ? {} : { maximum: max }) };
}

/** Merges b into a (allOf semantics). With `overlay`, b's annotations win (a $ref sibling). */
export function merge(a: Schema, b: Schema, overlay: boolean): Schema {
  const pick = <K extends keyof Schema>(k: K): Schema[K] => (overlay ? (b[k] ?? a[k]) : (a[k] ?? b[k]));
  const properties =
    a.properties === undefined && b.properties === undefined
      ? undefined
      : { ...(a.properties ?? {}), ...(b.properties ?? {}) };
  const type = pick('type');
  const format = pick('format');
  const enumValues = pick('enum');
  const items = pick('items');
  const title = pick('title');
  const description = pick('description');
  const minimum = pick('minimum');
  const maximum = pick('maximum');
  const refName = pick('refName');
  return {
    ...(type === undefined ? {} : { type }),
    nullable: overlay ? b.nullable || a.nullable : a.nullable && (b.nullable || b.type === undefined),
    ...(format === undefined ? {} : { format }),
    ...(enumValues === undefined ? {} : { enum: enumValues }),
    ...(properties === undefined ? {} : { properties }),
    required: [...new Set([...a.required, ...b.required])],
    ...(items === undefined ? {} : { items }),
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(minimum === undefined ? {} : { minimum }),
    ...(maximum === undefined ? {} : { maximum }),
    readOnly: a.readOnly || b.readOnly,
    writeOnly: a.writeOnly || b.writeOnly,
    circular: a.circular || b.circular,
    ...(refName === undefined ? {} : { refName }),
  };
}
