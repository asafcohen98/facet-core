// What a lifted page reads that the manifest does not map yet, from the calls the page made (recorded by the
// widget check, or by Cordon in front of the real API), and a manifest with those added. For a REST app the
// widget check notes which fields of each answer the page read, and the same rules follow. For a GraphQL app the
// page's own queries say exactly which fields it reads: each one a widget's list or record already answers
// becomes a field of that widget, decided by the same safe defaults as the generator (sensitive-looking ones
// hidden or masked, none reach the AI model); each other read becomes a background read (`context`) with only
// the fields the page selects. Writes (mutations) the manifest does not map are listed for a person, never
// drafted, since only the company can say who may take them.
import {
  isEnumType, isListType, isNonNullType, isObjectType, isScalarType, Kind, parse as parseGraphql,
  type FieldNode, type FragmentDefinitionNode, type GraphQLField, type GraphQLObjectType, type GraphQLOutputType, type GraphQLSchema, type OperationDefinitionNode, type SelectionSetNode,
} from 'graphql';
import { parse as parseYaml, stringify } from 'yaml';
import { loadApiDescription, loadGraphqlSchema } from './api-description';
import { fieldFor, labelOf, NEVER, snake, type ReviewItem } from './generate';
import { answerField, operationFor } from './check';
import { FIELD_KEY, loadManifest } from './index';

export interface RecordedCall {
  readonly method: string;
  readonly path: string;
  readonly body?: string | undefined;
  /** For a REST call: which fields of its answer the page read (`pets[].name`), as the widget check notes them. */
  readonly reads?: readonly string[] | undefined;
}

export interface Suggestion {
  /** The manifest with what the page reads added, as YAML. Unchanged when there is nothing to add. */
  readonly yaml: string;
  /** What was added, and what a person must still decide (writes no action maps, fields left out). */
  readonly added: readonly ReviewItem[];
  readonly review: readonly ReviewItem[];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : undefined);

const unwrap = (t: GraphQLOutputType): { named: GraphQLOutputType; list: boolean } => {
  let cur = t;
  let list = false;
  while (isNonNullType(cur) || isListType(cur)) {
    if (isListType(cur)) list = true;
    cur = cur.ofType as GraphQLOutputType;
  }
  return { named: cur, list };
};

/** A connection's records: `edges { node }` or `nodes`, as the generator reads a GraphQL list. */
function connectionOf(t: GraphQLOutputType): 'edges' | 'nodes' | undefined {
  const { named, list } = unwrap(t);
  if (list || !isObjectType(named)) return undefined;
  const f = named.getFields();
  if (f.nodes !== undefined && unwrap(f.nodes.type).list) return 'nodes';
  if (f.edges !== undefined && unwrap(f.edges.type).list) return 'edges';
  return undefined;
}

/** The leaf paths a selection reads from a value of this type, `[]` marking each list: `address.city`, `zones[].name`. */
function leafPaths(schema: GraphQLSchema, type: GraphQLOutputType, sel: SelectionSetNode, fragments: ReadonlyMap<string, FragmentDefinitionNode>, prefix: string, out: Map<string, GraphQLOutputType>, depth = 0): void {
  const { named } = unwrap(type);
  if (!isObjectType(named) || depth > 8) return;
  const walk = (s: SelectionSetNode) => {
    for (const x of s.selections) {
      if (x.kind === Kind.INLINE_FRAGMENT) walk(x.selectionSet);
      else if (x.kind === Kind.FRAGMENT_SPREAD) {
        const f = fragments.get(x.name.value);
        if (f !== undefined) walk(f.selectionSet);
      } else field(x);
    }
  };
  const field = (x: FieldNode) => {
    const name = x.name.value;
    if (name.startsWith('__')) return;
    const def = (named as GraphQLObjectType).getFields()[name];
    if (def === undefined) return;
    const key = `${prefix}${name}${unwrap(def.type).list ? '[]' : ''}`;
    if (x.selectionSet === undefined) out.set(key, def.type);
    else leafPaths(schema, def.type, x.selectionSet, fragments, `${key}.`, out, depth + 1);
  };
  walk(sel);
}

/** The JSON-schema shape the generator's defaults read a field by. */
function shapeOf(t: GraphQLOutputType): Parameters<typeof fieldFor>[1] {
  const { named, list } = unwrap(t);
  if (list) return { type: 'array' };
  if (isEnumType(named)) return { type: 'string', enum: named.getValues().map((v) => v.name) };
  if (!isScalarType(named)) return { type: 'object' };
  if (named.name === 'Int' || named.name === 'Float' || named.name === 'Decimal') return { type: 'number' };
  if (named.name === 'Boolean') return { type: 'boolean' };
  if (/^(Date|DateTime)$/.test(named.name)) return { type: 'string', format: 'date-time' };
  return { type: 'string' };
}

const tooPrivate = (key: string) => key.split('.').some((p) => NEVER.test(snake(p.replace(/\[\]$/, ''))));

/** Adds what the page reads to the manifest. Throws when the manifest does not load. */
export function suggestFromCalls(opts: { readonly manifestText: string; readonly apiText: string; readonly calls: readonly RecordedCall[] }): Suggestion {
  const manifest = loadManifest(opts.manifestText);
  const raw = obj(parseYaml(opts.manifestText)) ?? {};
  const widgets = obj(raw.widgets) ?? {};
  const context = obj(raw.context) ?? {};
  const added: ReviewItem[] = [];
  const review: ReviewItem[] = [];
  const schema = loadGraphqlSchema(opts.apiText);
  const doc = loadApiDescription(opts.apiText).doc as { paths?: Record<string, Record<string, { operationId?: string; 'x-cordon-graphql'?: { kind: string; field: string } }>> };
  // Each Query and Mutation field's operation, as the API description names it.
  const opOf = new Map<string, string>();
  for (const item of Object.values(doc.paths ?? {})) for (const op of Object.values(item)) {
    const g = op['x-cordon-graphql'];
    if (g !== undefined && typeof op.operationId === 'string') opOf.set(`${g.kind}:${g.field}`, op.operationId);
  }
  const seen = new Set<string>();
  const touched = new Map<string, { field: string; by: Set<string>; from: number }>();

  for (const call of opts.calls) {
    if (schema === undefined || call.method.toUpperCase() !== 'POST' || call.body === undefined) continue;
    let req: { query?: unknown; operationName?: unknown };
    try {
      req = JSON.parse(call.body) as typeof req;
    } catch {
      continue;
    }
    if (typeof req.query !== 'string') continue;
    let parsed;
    try {
      parsed = parseGraphql(req.query, { maxTokens: 20_000 });
    } catch {
      continue;
    }
    const ops = parsed.definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
    const op = typeof req.operationName === 'string' ? ops.find((o) => o.name?.value === req.operationName) : ops[0];
    if (op === undefined || op.operation === 'subscription') continue;
    const fragments = new Map(parsed.definitions.filter((d): d is FragmentDefinitionNode => d.kind === Kind.FRAGMENT_DEFINITION).map((f) => [f.name.value, f]));
    const root = op.operation === 'query' ? schema.getQueryType() : schema.getMutationType();
    if (root == null) continue;
    const opName = op.name?.value ?? '(unnamed)';
    for (const sel of op.selectionSet.selections) {
      if (sel.kind !== Kind.FIELD || sel.name.value.startsWith('__')) continue;
      const def: GraphQLField<unknown, unknown> | undefined = root.getFields()[sel.name.value];
      if (def === undefined) continue;
      const opId = opOf.get(`${op.operation}:${def.name}`);
      if (op.operation === 'mutation') {
        const mapped = opId !== undefined && Object.values(manifest.widgets).some((w) => Object.values(w.actions).some((a) => a.execute.op === opId));
        if (!mapped && !seen.has(`m:${def.name}`)) {
          seen.add(`m:${def.name}`);
          review.push({ path: `mutation ${def.name}`, message: `The page sends ${def.name} (in ${opName}), which no action maps: add it to a widget's actions if people should be able to do it inside an agent` });
        }
        continue;
      }
      if (opId === undefined || sel.selectionSet === undefined) continue;
      // The page's fields of each record: under a connection's edges and node, or the record itself.
      const conn = connectionOf(def.type);
      const paths = new Map<string, GraphQLOutputType>();
      leafPaths(schema, def.type, sel.selectionSet, fragments, '', paths);
      const own = new Map<string, GraphQLOutputType>();
      const under = conn === 'edges' ? 'edges[].node.' : conn === 'nodes' ? 'nodes[].' : '';
      for (const [k, t] of paths) {
        if (under === '') own.set(k, t);
        else if (k.startsWith(under)) own.set(k.slice(under.length), t);
      }
      const found = Object.entries(manifest.widgets).find(([, w]) => w.source.op === opId || w.lookup?.op === opId);
      const rawWidget = found === undefined ? undefined : obj(widgets[found[0]]);
      if (found !== undefined && rawWidget !== undefined) {
        const [wid, w] = found;
        const fields = obj(rawWidget.fields) ?? {};
        for (const [k, t] of own) {
          if (k === w.recordId || Object.hasOwn(fields, k) || !FIELD_KEY.test(k)) continue;
          if (tooPrivate(k)) {
            if (!seen.has(`p:${wid}.${k}`)) { seen.add(`p:${wid}.${k}`); review.push({ path: `widgets.${wid}.fields`, message: `The page reads ${k}, which looks private, so it is not added; add it by hand if people should see it` }); }
            continue;
          }
          const f = fieldFor(k, shapeOf(t), labelOf(k));
          fields[k] = f.spec;
          added.push({ path: `widgets.${wid}.fields.${k}`, message: `the page reads it (${opName})${f.sensitive === undefined ? '' : `; ${f.sensitive === 'mask' ? 'masked' : 'hidden'} for everyone but admin`}` });
        }
        // A field the manifest withheld as a whole (`address`) is now mapped by its parts.
        const withheld = Array.isArray(rawWidget.withheld) ? (rawWidget.withheld as string[]) : [];
        const heads = new Set(Object.keys(fields).map((k) => k.split('.')[0]?.replace(/\[\]$/, '')));
        const left = withheld.filter((x) => !heads.has(x));
        if (left.length !== withheld.length) rawWidget.withheld = left;
        rawWidget.fields = fields;
        continue;
      }
      // Not a widget's: a background read the page makes, with only the fields it selects.
      const key = Object.entries(manifest.context).find(([, c]) => c.source.op === opId)?.[0] ?? snake(def.name);
      const entry = obj(context[key]) ?? { label: labelOf(def.name), source: { op: opId } };
      const have = new Set(Array.isArray(entry.fields) ? (entry.fields as string[]) : []);
      const before = have.size;
      const read = conn === undefined ? paths : own;
      for (const k of read.keys()) {
        const plain = k.replace(/\[\]/g, '');
        if (tooPrivate(k)) continue;
        if (/^[A-Za-z_][A-Za-z0-9_]{0,79}(\.[A-Za-z_][A-Za-z0-9_]{0,79}){0,5}$/.test(plain)) have.add(plain);
      }
      if (have.size === before) continue;
      entry.fields = [...have].slice(0, 200);
      context[key] = entry;
      const t = touched.get(key) ?? { field: def.name, by: new Set<string>(), from: before };
      t.by.add(opName);
      touched.set(key, t);
    }
  }
  // A REST app: the check notes which fields of each answer the page read.
  if (schema === undefined) {
    const doc0 = loadApiDescription(opts.apiText).doc;
    for (const call of opts.calls) {
      const hit = operationFor(doc0, call.method, call.path);
      if (hit === undefined) continue;
      const opId = hit.operationId;
      const what = `${call.method.toUpperCase()} ${call.path.split('?')[0] ?? call.path}`;
      if (call.method.toUpperCase() !== 'GET') {
        const mapped = Object.values(manifest.widgets).some((w) => Object.values(w.actions).some((a) => a.execute.op === opId));
        if (!mapped && !seen.has(`m:${opId}`)) {
          seen.add(`m:${opId}`);
          review.push({ path: `operation ${opId}`, message: `The page sends ${what}, which no action maps: add it to a widget's actions if people should be able to do it inside an agent` });
        }
        continue;
      }
      const reads = (call.reads ?? []).filter((k) => answerField(doc0, opId, k) !== undefined);
      if (reads.length === 0) continue;
      const found = Object.entries(manifest.widgets).find(([, w]) => w.source.op === opId || w.lookup?.op === opId);
      const rawWidget = found === undefined ? undefined : obj(widgets[found[0]]);
      if (found !== undefined && rawWidget !== undefined) {
        const [wid, w] = found;
        // Where the records sit in the answer: the list's items, or the one record a lookup answers.
        const under = w.source.op === opId ? `${w.source.items === undefined ? '' : `${w.source.items}`}[].` : w.lookup?.record === undefined ? '' : `${w.lookup.record}.`;
        const fields = obj(rawWidget.fields) ?? {};
        for (const full of reads) {
          if (!full.startsWith(under)) continue;
          const k = full.slice(under.length);
          if (k === w.recordId || Object.hasOwn(fields, k) || !FIELD_KEY.test(k)) continue;
          if (tooPrivate(k)) {
            if (!seen.has(`p:${wid}.${k}`)) { seen.add(`p:${wid}.${k}`); review.push({ path: `widgets.${wid}.fields`, message: `The page reads ${k}, which looks private, so it is not added; add it by hand if people should see it` }); }
            continue;
          }
          const f = fieldFor(k, (answerField(doc0, opId, full) ?? {}) as Parameters<typeof fieldFor>[1], labelOf(k));
          fields[k] = f.spec;
          added.push({ path: `widgets.${wid}.fields.${k}`, message: `the page reads it (${what})${f.sensitive === undefined ? '' : `; ${f.sensitive === 'mask' ? 'masked' : 'hidden'} for everyone but admin`}` });
        }
        const withheld = Array.isArray(rawWidget.withheld) ? (rawWidget.withheld as string[]) : [];
        const heads = new Set(Object.keys(fields).map((k) => k.split('.')[0]?.replace(/\[\]$/, '')));
        const left = withheld.filter((x) => !heads.has(x));
        if (left.length !== withheld.length) rawWidget.withheld = left;
        rawWidget.fields = fields;
        continue;
      }
      // Not a widget's: a background read. One that names a record in its path is no setting.
      if (hit.pathParams > 0) {
        if (!seen.has(`r:${opId}`)) {
          seen.add(`r:${opId}`);
          review.push({ path: `operation ${opId}`, message: `The page reads ${what}, which no widget maps: make it a widget's list or record (lookup) if people should see it inside an agent` });
        }
        continue;
      }
      const key = Object.entries(manifest.context).find(([, c]) => c.source.op === opId)?.[0] ?? snake(opId);
      const entry = obj(context[key]) ?? { label: labelOf(opId), source: { op: opId } };
      const have = new Set(Array.isArray(entry.fields) ? (entry.fields as string[]) : []);
      const before = have.size;
      for (const k of reads) {
        const plain = k.replace(/\[\]/g, '').replace(/^\./, '');
        if (plain === '' || tooPrivate(k)) continue;
        if (/^[A-Za-z_][A-Za-z0-9_]{0,79}(\.[A-Za-z_][A-Za-z0-9_]{0,79}){0,5}$/.test(plain)) have.add(plain);
      }
      if (have.size === before) continue;
      entry.fields = [...have].slice(0, 200);
      context[key] = entry;
      const t = touched.get(key) ?? { field: what, by: new Set<string>(), from: before };
      touched.set(key, t);
    }
  }
  for (const [key, t] of touched) {
    const n = (obj(context[key])?.fields as string[] | undefined)?.length ?? 0;
    added.push({ path: `context.${key}`, message: `the page reads ${t.field}${t.by.size === 0 ? '' : ` (${[...t.by].join(', ')})`}: ${t.from === 0 ? `only the ${String(n)} field(s) it selects pass` : `${String(n - t.from)} more field(s) it selects`}. Check these are your organisation's settings, not customer records, or add requires` });
  }

  if (added.length === 0) return { yaml: opts.manifestText, added, review };
  const next = { ...raw, widgets, ...(Object.keys(context).length === 0 ? {} : { context }) };
  const yaml = stringify(next, { lineWidth: 0 });
  loadManifest(yaml);
  return { yaml, added, review };
}
