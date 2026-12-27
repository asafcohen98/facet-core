// Cordon's side of a lifted widget whose app talks GraphQL (see http-bridge for REST). The app sends its own
// queries, written for its own screens: `warehouses(first: 20, filter: ...) { edges { node { ...Fields } } }`.
// Cordon reads each root field of the query and answers only those the manifest maps, each through the
// gates for the signed-in person:
//   - a widget's list field   -> the Render Gate, the rows shaped as the query asks (a connection's edges
//                                and nodes, `__typename`s from the schema), with only the fields this person
//                                may see: a field the gate withheld, or one Cordon does not hold, is null (an
//                                object the schema says is always there comes back with its fields null);
//   - a widget's record field -> the same record, from this person's latest render of that widget;
//   - an action's mutation    -> the Action Gate, with the capability minted for that record at render;
//   - a context entry's field -> Cordon reads it with only the fields the manifest lists (the shop's
//                                settings, its channels), checked against the entry's `requires`, logged.
// Any other root field is null, with an error that says Cordon does not answer it inside an agent.
import type { RestOp } from '@facet/adapters';
import type { Manifest } from '@facet/manifest';
import {
  isAbstractType, isLeafType, isListType, isNonNullType, isObjectType, Kind, parse, typeFromAST, valueFromAST,
  type DirectiveNode, type FieldNode, type FragmentDefinitionNode, type GraphQLField, type GraphQLObjectType, type GraphQLOutputType, type GraphQLSchema,
  type OperationDefinitionNode, type SelectionSetNode,
} from 'graphql';

type Json = Record<string, unknown>;

/** What one root field of the app's query means in the manifest. */
export type GraphqlTarget =
  | { readonly kind: 'list'; readonly widget: string; readonly params: Record<string, string>; readonly unwrap?: 'nodes' | 'edges' | undefined }
  | { readonly kind: 'record'; readonly widget: string; readonly recordId: string }
  | { readonly kind: 'action'; readonly widget: string; readonly action: string; readonly recordId: string; readonly input: Record<string, unknown> }
  | { readonly kind: 'context'; readonly key: string; readonly params: Record<string, string>; readonly unwrap?: 'nodes' | 'edges' | undefined };

/** One root field of the request: where its answer goes, and what it asks for. */
export interface GraphqlRootField {
  readonly key: string;
  readonly name: string;
  readonly node: FieldNode;
  readonly def: GraphQLField<unknown, unknown> | undefined;
  readonly target: GraphqlTarget | undefined;
  /** The context entry that reads the same field, for a page whose own widget is not the one the field maps to. */
  readonly context?: ContextTarget | undefined;
}

export type ContextTarget = Extract<GraphqlTarget, { kind: 'context' }>;

export interface GraphqlRequest {
  readonly operation: 'query' | 'mutation';
  readonly fields: readonly GraphqlRootField[];
  /** The document's fragments and the operation's variables, for shaping the answers. */
  readonly ctx: Ctx;
}

interface Ctx { readonly fragments: ReadonlyMap<string, FragmentDefinitionNode>; readonly vars: Json }

/** How Cordon reads and answers a lifted GraphQL app's requests. */
export interface GraphqlBridge {
  /** The request, or why it can't be answered (not GraphQL, a subscription, a document that does not parse). */
  read(body: string): GraphqlRequest | { readonly error: string } | undefined;
  /** One root field's answer, shaped as the query asks, from what Cordon holds (rows, a record, an action's result). */
  shape(req: GraphqlRequest, field: GraphqlRootField, value: unknown): unknown;
}

const obj = (v: unknown): Json | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : undefined);

export function graphqlBridge(schema: GraphQLSchema, ops: Readonly<Record<string, RestOp>>, manifest: Manifest): GraphqlBridge {
  // Each Query and Mutation field Cordon's operations call, by field name.
  const byField = { query: new Map<string, string>(), mutation: new Map<string, string>() };
  for (const [id, op] of Object.entries(ops)) if (op.graphql !== undefined) byField[op.graphql.kind].set(op.graphql.field, id);

  const contextOf = (kind: 'query' | 'mutation', field: string, args: Json): ContextTarget | undefined => {
    const opId = kind === 'query' ? byField.query.get(field) : undefined;
    if (opId === undefined) return undefined;
    for (const [cid, c] of Object.entries(manifest.context)) {
      if (c.source.op !== opId) continue;
      const params: Record<string, string> = {};
      for (const p of c.source.params) {
        const v = args[p];
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') params[p] = String(v);
      }
      return { kind: 'context', key: cid, params, unwrap: ops[opId]?.graphql?.unwrap };
    }
    return undefined;
  };
  const targetOf = (kind: 'query' | 'mutation', field: string, args: Json): GraphqlTarget | undefined => {
    const opId = byField[kind].get(field);
    const op = opId === undefined ? undefined : ops[opId];
    if (opId === undefined || op?.graphql === undefined) return undefined;
    const g = op.graphql;
    const idOf = () => {
      const v = g.idArg === undefined ? undefined : args[g.idArg];
      return typeof v === 'string' || typeof v === 'number' ? String(v) : undefined;
    };
    for (const [wid, w] of Object.entries(manifest.widgets)) {
      if (kind === 'query' && w.source.op === opId) {
        const params: Record<string, string> = {};
        for (const p of w.source.params) {
          const v = args[p];
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') params[p] = String(v);
        }
        return { kind: 'list', widget: wid, params, unwrap: g.unwrap };
      }
      if (kind === 'query' && w.lookup?.op === opId) {
        const id = idOf();
        return id === undefined ? undefined : { kind: 'record', widget: wid, recordId: id };
      }
      if (kind === 'mutation') {
        for (const [aid, a] of Object.entries(w.actions)) {
          if (a.execute.op !== opId) continue;
          const id = idOf();
          if (id === undefined) return undefined;
          const inner = g.input === undefined ? undefined : obj(args[g.input]);
          const input = inner ?? Object.fromEntries(Object.entries(args).filter(([k]) => k !== g.idArg));
          return { kind: 'action', widget: wid, action: aid, recordId: id, input };
        }
      }
    }
    return contextOf(kind, field, args);
    return undefined;
  };

  return {
    read(body) {
      let req: { query?: unknown; variables?: unknown; operationName?: unknown };
      try {
        req = JSON.parse(body) as typeof req;
      } catch {
        return undefined;
      }
      if (typeof req !== 'object' || req === null || typeof req.query !== 'string') return undefined;
      let doc;
      try {
        doc = parse(req.query, { maxTokens: 20_000 });
      } catch (e) {
        return { error: `The query does not parse: ${e instanceof Error ? e.message.split('\n')[0] ?? '' : ''}` };
      }
      const operations = doc.definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
      const op = typeof req.operationName === 'string' ? operations.find((o) => o.name?.value === req.operationName) : operations.length === 1 ? operations[0] : undefined;
      if (op === undefined) return { error: 'Name the operation to run.' };
      if (op.operation === 'subscription') return { error: 'Cordon does not answer subscriptions inside an agent.' };
      const kind = op.operation;
      const root = kind === 'query' ? schema.getQueryType() : schema.getMutationType();
      if (root == null) return { error: `The schema has no ${kind} type.` };
      const fragments = new Map(doc.definitions.filter((d): d is FragmentDefinitionNode => d.kind === Kind.FRAGMENT_DEFINITION).map((f) => [f.name.value, f]));
      const variables = obj(req.variables) ?? {};
      // The variables as the operation declares them, with their defaults.
      const vars: Json = {};
      for (const v of op.variableDefinitions ?? []) {
        const name = v.variable.name.value;
        if (Object.hasOwn(variables, name)) vars[name] = variables[name];
        else if (v.defaultValue !== undefined) {
          const t = typeFromAST(schema, v.type);
          if (t !== undefined) vars[name] = valueFromAST(v.defaultValue, t as never);
        }
      }
      const fields: GraphqlRootField[] = [];
      for (const node of collect(schema, root, op.selectionSet, fragments, vars)) {
        const name = node.name.value;
        const def = root.getFields()[name];
        const args: Json = {};
        for (const a of node.arguments ?? []) {
          const argDef = def?.args.find((x) => x.name === a.name.value);
          if (argDef !== undefined) args[a.name.value] = valueFromAST(a.value, argDef.type, vars);
        }
        const target = name === '__typename' ? undefined : targetOf(kind, name, args);
        fields.push({ key: node.alias?.value ?? name, name, node, def, target, context: target?.kind === 'context' || name === '__typename' ? undefined : contextOf(kind, name, args) });
      }
      return { operation: kind, fields, ctx: { fragments, vars } };
    },
    shape(req, field, value) {
      return field.def === undefined ? null : shapeValue(schema, field.def.type, field.node.selectionSet, value, req.ctx);
    },
  };
}

/** The fields a selection set asks of an object type: fragments spread, @skip and @include applied. */
function collect(schema: GraphQLSchema, type: GraphQLObjectType, sel: SelectionSetNode, fragments: ReadonlyMap<string, FragmentDefinitionNode>, vars: Json, out: FieldNode[] = []): FieldNode[] {
  for (const s of sel.selections) {
    if (!included(s.directives ?? [], vars)) continue;
    if (s.kind === Kind.FIELD) out.push(s);
    else if (s.kind === Kind.INLINE_FRAGMENT) {
      if (s.typeCondition === undefined || applies(schema, s.typeCondition.name.value, type)) collect(schema, type, s.selectionSet, fragments, vars, out);
    } else {
      const f = fragments.get(s.name.value);
      if (f !== undefined && applies(schema, f.typeCondition.name.value, type)) collect(schema, type, f.selectionSet, fragments, vars, out);
    }
  }
  return out;
}

function applies(schema: GraphQLSchema, condition: string, type: GraphQLObjectType): boolean {
  if (condition === type.name) return true;
  const c = schema.getType(condition);
  return c !== undefined && c !== null && isAbstractType(c) && schema.isSubType(c, type);
}

function included(directives: readonly DirectiveNode[], vars: Json): boolean {
  for (const d of directives) {
    if (d.name.value !== 'skip' && d.name.value !== 'include') continue;
    const v = d.arguments?.find((a) => a.name.value === 'if')?.value;
    const on = v?.kind === Kind.BOOLEAN ? v.value : v?.kind === Kind.VARIABLE ? vars[v.name.value] === true : false;
    if (d.name.value === 'skip' && on) return false;
    if (d.name.value === 'include' && !on) return false;
  }
  return true;
}

/** A value shaped as the query asks: only the fields it selects, each null when Cordon does not hold it. */
function shapeValue(schema: GraphQLSchema, type: GraphQLOutputType, sel: SelectionSetNode | undefined, value: unknown, ctx: Ctx): unknown {
  const t = isNonNullType(type) ? type.ofType : type;
  if (value === undefined || value === null) {
    // Something the schema promises is always there, held back from this person: an empty list, or the object with
    // each of its fields empty, so the app shows nothing there instead of failing on a null it never expects.
    if (!isNonNullType(type)) return null;
    if (isListType(t)) return [];
    if (isObjectType(t) && sel !== undefined) return shapeValue(schema, t, sel, {}, ctx);
    return null;
  }
  if (isListType(t)) return Array.isArray(value) ? value.map((v) => shapeValue(schema, t.ofType, sel, v, ctx)) : null;
  if (isLeafType(t)) return typeof value === 'object' ? null : value;
  const source = obj(value);
  if (source === undefined || sel === undefined) return null;
  let concrete: GraphQLObjectType | undefined;
  if (isObjectType(t)) concrete = t;
  else {
    const named = typeof source.__typename === 'string' ? schema.getType(source.__typename) : undefined;
    concrete = named !== undefined && named !== null && isObjectType(named) ? named : schema.getPossibleTypes(t)[0];
  }
  if (concrete === undefined) return null;
  const out: Json = {};
  for (const f of collect(schema, concrete, sel, ctx.fragments, ctx.vars)) {
    const key = f.alias?.value ?? f.name.value;
    if (f.name.value === '__typename') {
      out[key] = concrete.name;
      continue;
    }
    const def = concrete.getFields()[f.name.value];
    out[key] = def === undefined ? null : shapeValue(schema, def.type, f.selectionSet, source[f.name.value], ctx);
  }
  return out;
}

/** The rows of a list as the root field holds them: a connection's edges or nodes, or a plain list. */
export function asConnection(records: readonly Json[], unwrap: 'nodes' | 'edges' | undefined): unknown {
  if (unwrap === undefined) return records;
  const ids = records.map((r) => (typeof r.id === 'string' ? r.id : null));
  const pageInfo = { hasNextPage: false, hasPreviousPage: false, startCursor: ids[0] ?? null, endCursor: ids.at(-1) ?? null };
  return unwrap === 'nodes'
    ? { nodes: records, pageInfo, totalCount: records.length }
    : { edges: records.map((node, i) => ({ node, cursor: ids[i] })), pageInfo, totalCount: records.length };
}

