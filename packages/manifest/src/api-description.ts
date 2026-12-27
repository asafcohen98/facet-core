// The company's API description, whatever it is written in, as the OpenAPI 3 document the rest of Cordon
// reads (the manifest generator, the contract check, the backend's operations, the widget API map):
//  - OpenAPI 3.x, as it is;
//  - Swagger 2.0 (older Java and Node APIs, PostgREST and Supabase), converted;
//  - a GraphQL schema (SDL, or the JSON an introspection query returns), as one operation per Query and
//    Mutation field. Each carries `x-cordon-graphql`: the document Cordon sends, the field to read back,
//    and how to unwrap a connection, so the REST backend adapter can run it as a GraphQL request.
import {
  buildClientSchema, buildSchema, isEnumType, isInputObjectType, isListType, isNonNullType, isObjectType, isScalarType,
  type GraphQLArgument, type GraphQLField, type GraphQLInputType, type GraphQLNamedType, type GraphQLObjectType, type GraphQLOutputType, type GraphQLSchema,
  type IntrospectionQuery,
} from 'graphql';
import { parse } from 'yaml';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : undefined);

export type ApiKind = 'openapi' | 'swagger2' | 'graphql';
export interface ApiDescription {
  readonly kind: ApiKind;
  /** An OpenAPI 3 document. */
  readonly doc: Json;
}

/** What `x-cordon-graphql` on an operation says. */
export interface GraphqlOperation {
  readonly kind: 'query' | 'mutation';
  /** The field of Query or Mutation the operation calls. */
  readonly field: string;
  /** The whole document Cordon sends, with every argument as a variable. */
  readonly document: string;
  /** The argument names, in the order the document declares them. */
  readonly args: readonly string[];
  /** The argument filled with the record's id (Cordon passes it as `id`), when there is one. */
  readonly idArg?: string;
  /** A mutation taking one input object: the action's inputs go inside it. */
  readonly input?: string;
  /** A connection: the records sit under `nodes`, or under `edges[].node`. */
  readonly unwrap?: 'nodes' | 'edges';
  /** The fields of the input object, the only ones Cordon puts inside it. */
  readonly inputFields?: readonly string[];
}

/** The GraphQL schema itself (SDL or introspection JSON), for what needs its types; undefined for any other description. */
export function loadGraphqlSchema(text: string): GraphQLSchema | undefined {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{') && looksLikeSdl(trimmed)) return buildSchema(text);
  let raw: unknown;
  try {
    raw = parse(text, { maxAliasCount: 0 });
  } catch {
    return undefined;
  }
  const doc = obj(raw);
  const introspection = obj(obj(doc?.data)?.__schema) !== undefined ? obj(doc?.data) : obj(doc?.__schema) !== undefined ? doc : undefined;
  return introspection === undefined ? undefined : buildClientSchema(introspection as unknown as IntrospectionQuery);
}

/** Reads an API description: OpenAPI 3, Swagger 2.0, or a GraphQL schema (SDL or introspection JSON). */
export function loadApiDescription(text: string): ApiDescription {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{') && looksLikeSdl(trimmed)) return { kind: 'graphql', doc: graphqlToOpenApi(buildSchema(text)) };
  let raw: unknown;
  try {
    raw = parse(text, { maxAliasCount: 0 });
  } catch (e) {
    throw new Error(`not an API description: ${e instanceof Error ? (e.message.split('\n')[0] ?? '') : ''}`, { cause: e });
  }
  const doc = obj(raw);
  const introspection = obj(obj(doc?.data)?.__schema) !== undefined ? obj(doc?.data) : obj(doc?.__schema) !== undefined ? doc : undefined;
  if (introspection !== undefined) return { kind: 'graphql', doc: graphqlToOpenApi(buildClientSchema(introspection as unknown as IntrospectionQuery)) };
  if (doc === undefined) throw new Error('not an API description');
  if (typeof doc.swagger === 'string' && doc.swagger.startsWith('2')) return { kind: 'swagger2', doc: swagger2ToOpenApi(doc) };
  if (typeof doc.openapi === 'string' && doc.openapi.startsWith('3')) return { kind: 'openapi', doc };
  if (obj(doc.paths) !== undefined) return { kind: 'openapi', doc };
  throw new Error('not an API description: no openapi, swagger or GraphQL schema in it');
}

const looksLikeSdl = (t: string) => /^\s*(?:"""[\s\S]*?"""\s*|#.*\n\s*)*(?:schema|type|extend|interface|enum|input|scalar|union|directive)\b/.test(t) && /\btype\s+\w+/.test(t) && !/^\s*(openapi|swagger)\s*:/m.test(t);

// ---- Swagger 2.0 ----------------------------------------------------------------------------------------

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'] as const;
const SCHEMA_KEYS = ['type', 'format', 'items', 'enum', 'default', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'uniqueItems', 'multipleOf'];

/** `#/definitions/X` → `#/components/schemas/X`, and the same for parameters and responses, everywhere. */
function rewriteRefs(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(rewriteRefs);
  const o = obj(v);
  if (o === undefined) return v;
  const out: Json = {};
  for (const [k, x] of Object.entries(o)) {
    if (k === '$ref' && typeof x === 'string') out[k] = x.replace(/^#\/definitions\//, '#/components/schemas/').replace(/^#\/parameters\//, '#/components/parameters/').replace(/^#\/responses\//, '#/components/responses/');
    else if (k === 'x-nullable') out.nullable = x;
    else out[k] = rewriteRefs(x);
  }
  return out;
}

/** Converts a Swagger 2.0 document to OpenAPI 3.0: servers, components, request bodies and responses. */
export function swagger2ToOpenApi(spec: Json): Json {
  const s = rewriteRefs(spec) as Json;
  const globalParams = obj(s.parameters) ?? {};
  const resolveParam = (p: unknown): Json | undefined => {
    const o = obj(p);
    const ref = typeof o?.$ref === 'string' ? o.$ref.match(/^#\/components\/parameters\/(.+)$/)?.[1] : undefined;
    return ref === undefined ? o : obj(globalParams[ref]);
  };
  const produces = Array.isArray(s.produces) ? (s.produces as string[]) : ['application/json'];
  const consumes = Array.isArray(s.consumes) ? (s.consumes as string[]) : ['application/json'];
  const jsonType = (types: readonly string[]) => types.find((t) => /json/.test(t)) ?? 'application/json';

  const convertParam = (p: Json): Json => {
    const schema: Json = {};
    for (const k of SCHEMA_KEYS) if (p[k] !== undefined) schema[k] = p[k];
    const out: Json = { name: p.name, in: p.in, ...(p.required === undefined ? {} : { required: p.required }), ...(p.description === undefined ? {} : { description: p.description }), schema };
    return out;
  };
  const convertResponses = (responses: unknown, types: readonly string[]): Json => {
    const out: Json = {};
    for (const [code, r] of Object.entries(obj(responses) ?? {})) {
      const ro = obj(r);
      if (ro === undefined) continue;
      if (typeof ro.$ref === 'string') { out[code] = ro; continue; }
      const { schema, examples: _e, headers: _h, ...rest } = ro;
      out[code] = { description: typeof rest.description === 'string' ? rest.description : '', ...(schema === undefined ? {} : { content: { [jsonType(types)]: { schema } } }) };
    }
    return out;
  };

  const paths: Json = {};
  for (const [path, item] of Object.entries(obj(s.paths) ?? {})) {
    const pi = obj(item);
    if (pi === undefined) continue;
    const shared = (Array.isArray(pi.parameters) ? pi.parameters : []).map(resolveParam).filter((p): p is Json => p !== undefined);
    const outItem: Json = {};
    const sharedPlain = shared.filter((p) => p.in !== 'body' && p.in !== 'formData');
    if (sharedPlain.length > 0) outItem.parameters = sharedPlain.map(convertParam);
    for (const m of METHODS) {
      const op = obj(pi[m]);
      if (op === undefined) continue;
      const own = (Array.isArray(op.parameters) ? op.parameters : []).map(resolveParam).filter((p): p is Json => p !== undefined);
      // An operation's own parameter replaces a shared one with the same name and place.
      const all = [...shared.filter((p) => !own.some((q) => q.name === p.name && q.in === p.in)), ...own];
      const body = all.find((p) => p.in === 'body');
      const form = all.filter((p) => p.in === 'formData');
      const types = Array.isArray(op.consumes) ? (op.consumes as string[]) : consumes;
      const { parameters: _p, consumes: _c, produces: opProduces, responses, schemes: _s, ...rest } = op;
      const outOp: Json = { ...rest };
      const plain = own.filter((p) => p.in !== 'body' && p.in !== 'formData');
      if (plain.length > 0) outOp.parameters = plain.map(convertParam);
      if (body !== undefined) outOp.requestBody = { ...(body.required === true ? { required: true } : {}), content: { [jsonType(types)]: { schema: body.schema ?? {} } } };
      else if (form.length > 0) {
        const media = types.includes('multipart/form-data') ? 'multipart/form-data' : 'application/x-www-form-urlencoded';
        const required = form.filter((p) => p.required === true).map((p) => p.name);
        outOp.requestBody = { content: { [media]: { schema: { type: 'object', properties: Object.fromEntries(form.map((p) => [p.name, (convertParam(p).schema as Json)])), ...(required.length === 0 ? {} : { required }) } } } };
      }
      outOp.responses = convertResponses(responses, Array.isArray(opProduces) ? (opProduces as string[]) : produces);
      outItem[m] = outOp;
    }
    paths[path] = outItem;
  }

  const schemes = Array.isArray(s.schemes) ? (s.schemes as string[]) : [];
  const base = typeof s.basePath === 'string' ? s.basePath.replace(/\/$/, '') : '';
  const servers = typeof s.host === 'string' ? [{ url: `${schemes.includes('https') || schemes.length === 0 ? 'https' : (schemes[0] ?? 'https')}://${s.host}${base}` }] : base === '' ? [] : [{ url: base }];
  const plainGlobals = Object.fromEntries(Object.entries(globalParams).filter(([, p]) => obj(p)?.in !== 'body' && obj(p)?.in !== 'formData').map(([k, p]) => [k, convertParam(obj(p) ?? {})]));
  return {
    openapi: '3.0.3',
    info: obj(s.info) ?? { title: 'API', version: '1' },
    ...(servers.length === 0 ? {} : { servers }),
    paths,
    components: {
      schemas: obj(s.definitions) ?? {},
      ...(Object.keys(plainGlobals).length === 0 ? {} : { parameters: plainGlobals }),
      ...(obj(s.responses) === undefined ? {} : { responses: convertResponses(s.responses, produces) }),
      ...(obj(s.securityDefinitions) === undefined ? {} : { securitySchemes: s.securityDefinitions }),
    },
  };
}

// ---- GraphQL -------------------------------------------------------------------------------------------

/** Fields a document selects, at most this deep and this many, so a request stays small. */
const MAX_DEPTH = 3;
const MAX_FIELDS = 300;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,79}$/;

const unwrapType = (t: GraphQLOutputType | GraphQLInputType): { named: GraphQLNamedType; list: boolean } => {
  let cur = t;
  let list = false;
  while (isNonNullType(cur) || isListType(cur)) {
    if (isListType(cur)) list = true;
    cur = cur.ofType as typeof cur;
  }
  return { named: cur as GraphQLNamedType, list };
};
const isLeaf = (t: GraphQLNamedType) => isScalarType(t) || isEnumType(t);
const needsArgs = (f: GraphQLField<unknown, unknown>) => f.args.some((a) => isNonNullType(a.type) && a.defaultValue === undefined);

function scalarSchema(t: GraphQLNamedType): Json {
  if (isEnumType(t)) return { type: 'string', enum: t.getValues().map((v) => v.name) };
  switch (t.name) {
    case 'Int': return { type: 'integer' };
    case 'Float': return { type: 'number' };
    case 'Boolean': return { type: 'boolean' };
    default: return { type: 'string' };
  }
}

/** The records a field returns: the object type itself, or its connection's node type. */
function recordOf(t: GraphQLOutputType): { type: GraphQLNamedType; list: boolean; unwrap?: 'nodes' | 'edges' } {
  const { named, list } = unwrapType(t);
  if (!list && isObjectType(named)) {
    const fields = named.getFields();
    const nodes = fields.nodes === undefined ? undefined : unwrapType(fields.nodes.type);
    if (nodes?.list === true && isObjectType(nodes.named)) return { type: nodes.named, list: true, unwrap: 'nodes' };
    const edges = fields.edges === undefined ? undefined : unwrapType(fields.edges.type);
    const node = edges?.list === true && isObjectType(edges.named) ? edges.named.getFields().node : undefined;
    if (node !== undefined && isObjectType(unwrapType(node.type).named)) return { type: unwrapType(node.type).named, list: true, unwrap: 'edges' };
  }
  return { type: named, list };
}

/**
 * A connection a record holds (a warehouse's shipping zones): its node type, and the argument that says how
 * many to send when it has one (Saleor's connections answer nothing without it).
 */
function innerConnection(f: GraphQLField<unknown, unknown>): { node: GraphQLObjectType; unwrap: 'nodes' | 'edges'; first?: string } | undefined {
  const rec = recordOf(f.type);
  if (rec.unwrap === undefined || !isObjectType(rec.type)) return undefined;
  const first = f.args.find((a) => a.name === 'first' && !isNonNullType(a.type) && typeName(a.type) === 'Int');
  return { node: rec.type, unwrap: rec.unwrap, ...(first === undefined ? {} : { first: first.name }) };
}

/** The selection set for a record type: its plain fields, and those of the objects and connections it holds, three levels deep. */
function selection(t: GraphQLObjectType, depth: number, budget: { left: number }): string {
  const parts: string[] = [];
  for (const f of Object.values(t.getFields())) {
    if (budget.left <= 0) break;
    if (needsArgs(f) || f.name.startsWith('__')) continue;
    const { named } = unwrapType(f.type);
    if (isLeaf(named)) { parts.push(f.name); budget.left--; continue; }
    if (depth >= MAX_DEPTH || !isObjectType(named)) continue;
    const conn = depth > 1 ? undefined : innerConnection(f);
    if (conn !== undefined) {
      const inner = selection(conn.node, depth + 1, budget);
      const call = conn.first === undefined ? '' : `(${conn.first}: 100)`;
      const total = Object.hasOwn(named.getFields(), 'totalCount') ? ' totalCount' : '';
      if (inner !== '') parts.push(`${f.name}${call} { ${conn.unwrap === 'nodes' ? `nodes { ${inner} }` : `edges { node { ${inner} } }`}${total} }`);
      continue;
    }
    const inner = selection(named, depth + 1, budget);
    if (inner !== '') parts.push(`${f.name} { ${inner} }`);
  }
  return parts.join(' ');
}

/** The JSON schema of the record a document selects, so the manifest generator and check see its fields. */
function recordSchema(t: GraphQLObjectType, depth: number, budget: { left: number }): Json {
  const properties: Json = {};
  for (const f of Object.values(t.getFields())) {
    if (budget.left <= 0) break;
    if (needsArgs(f) || f.name.startsWith('__')) continue;
    const { named, list } = unwrapType(f.type);
    let s: Json | undefined;
    if (isLeaf(named)) { s = scalarSchema(named); budget.left--; }
    else if (depth < MAX_DEPTH && isObjectType(named)) {
      const conn = depth > 1 ? undefined : innerConnection(f);
      if (conn !== undefined) {
        const node = recordSchema(conn.node, depth + 1, budget);
        const rows = conn.unwrap === 'nodes' ? { nodes: { type: 'array', items: node } } : { edges: { type: 'array', items: { type: 'object', properties: { node } } } };
        s = { type: 'object', properties: { ...rows, ...(Object.hasOwn(named.getFields(), 'totalCount') ? { totalCount: { type: 'integer' } } : {}) } };
      } else s = recordSchema(named, depth + 1, budget);
    }
    if (s !== undefined) properties[f.name] = list ? { type: 'array', items: s } : s;
  }
  return { type: 'object', properties };
}

const typeName = (t: GraphQLInputType): string => String(t);

/** One operation per Query and Mutation field, as an OpenAPI 3 document Cordon can draft a manifest from and call. */
export function graphqlToOpenApi(schema: GraphQLSchema): Json {
  const paths: Json = {};
  const schemas: Json = {};
  const recordRef = (t: GraphQLObjectType) => {
    if (!Object.hasOwn(schemas, t.name)) {
      schemas[t.name] = {};
      schemas[t.name] = recordSchema(t, 1, { left: MAX_FIELDS });
    }
    return { $ref: `#/components/schemas/${t.name}` };
  };
  // Where one record type is read by its id, so a mutation that takes that id can sit under it, as REST actions do.
  const lookupPath = new Map<string, string>();

  const ops: { kind: 'query' | 'mutation'; f: GraphQLField<unknown, unknown> }[] = [
    ...Object.values(schema.getQueryType()?.getFields() ?? {}).map((f) => ({ kind: 'query' as const, f })),
    ...Object.values(schema.getMutationType()?.getFields() ?? {}).map((f) => ({ kind: 'mutation' as const, f })),
  ].filter(({ f }) => NAME.test(f.name) && !f.name.startsWith('__'));
  const seen = new Set<string>();

  for (const { kind, f } of ops) {
    if (seen.has(f.name)) continue;
    seen.add(f.name);
    const rec = recordOf(f.type);
    const args = f.args.filter((a) => NAME.test(a.name));
    // The argument a record is read or changed by: a required id, or else an optional `id: ID` among other ways
    // to name it, as Saleor's `product(id, slug, externalReference)` and `productUpdate(id, externalReference, input)`.
    const idArg = args.find((a) => isNonNullType(a.type) && isScalarType(unwrapType(a.type).named) && (a.name === 'id' || /(^|[a-z])Id$/.test(a.name) || a.name.endsWith('_id')))
      ?? (rec.list ? undefined : args.find((a) => a.name === 'id' && !isListType(a.type) && unwrapType(a.type).named.name === 'ID'));
    // The one input object a mutation takes, beside plain arguments.
    const inputs = kind === 'mutation' ? args.filter((a) => a !== idArg && isInputObjectType(unwrapType(a.type).named)) : [];
    const inputArg = inputs.length === 1 ? inputs[0] : undefined;

    // A connection that must be told how many records to send (Saleor's do) gets 50 unless asked for another number.
    const firstArg = rec.unwrap === undefined ? undefined : args.find((a) => a.name === 'first' && !isNonNullType(a.type) && typeName(a.type) === 'Int');
    const vars = args.map((a) => `$${a.name}: ${typeName(a.type)}${a === firstArg ? ' = 50' : ''}`).join(', ');
    const call = args.map((a) => `${a.name}: $${a.name}`).join(', ');
    const sel = isObjectType(rec.type) ? selection(rec.type, 1, { left: MAX_FIELDS }) : '';
    const body = sel === '' ? '' : rec.unwrap === 'nodes' ? ` { nodes { ${sel} } }` : rec.unwrap === 'edges' ? ` { edges { node { ${sel} } } }` : ` { ${sel} }`;
    const document = `${kind} Cordon_${f.name}${vars === '' ? '' : `(${vars})`} { ${f.name}${call === '' ? '' : `(${call})`}${body} }`;
    const ext: GraphqlOperation = {
      kind, field: f.name, document, args: args.map((a) => a.name),
      ...(idArg === undefined ? {} : { idArg: idArg.name }),
      ...(inputArg === undefined ? {} : { input: inputArg.name }),
      ...(rec.unwrap === undefined ? {} : { unwrap: rec.unwrap }),
      ...(inputArg === undefined ? {} : { inputFields: Object.keys((unwrapType(inputArg.type).named as unknown as { getFields(): Record<string, unknown> }).getFields()).filter((n) => NAME.test(n)) }),
    };

    const result = isObjectType(rec.type) ? recordRef(rec.type) : isLeaf(rec.type) ? scalarSchema(rec.type) : { type: 'object' };
    const responseSchema = rec.list ? { type: 'array', items: result } : result;
    const responses = { 200: { description: f.description ?? f.name, content: { 'application/json': { schema: responseSchema } } } };

    const param = (a: GraphQLArgument, where: 'path' | 'query') => {
      const { named, list } = unwrapType(a.type);
      const s = isLeaf(named) ? scalarSchema(named) : { type: 'object' };
      return { name: a.name, in: where, required: where === 'path' || isNonNullType(a.type), schema: list ? { type: 'array', items: s } : s, ...(a.description == null ? {} : { description: a.description }) };
    };

    if (kind === 'query') {
      const path = idArg !== undefined && !rec.list ? `/${f.name}/{${idArg.name}}` : `/${f.name}`;
      if (idArg !== undefined && !rec.list && isObjectType(rec.type)) lookupPath.set(rec.type.name, `/${f.name}/{${idArg.name}}`);
      const parameters = args.filter((a) => isLeaf(unwrapType(a.type).named)).map((a) => param(a, a === idArg && !rec.list ? 'path' : 'query'));
      paths[path] = { ...(obj(paths[path]) ?? {}), get: { operationId: f.name, ...(f.description == null ? {} : { summary: f.description }), ...(parameters.length === 0 ? {} : { parameters }), responses, 'x-cordon-graphql': ext } };
    } else {
      // The action's inputs: the input object's fields when the mutation takes one, otherwise its plain arguments.
      const source = inputArg === undefined ? args.filter((a) => a !== idArg) : Object.values((unwrapType(inputArg.type).named as unknown as { getFields(): Record<string, GraphQLArgument> }).getFields());
      const properties: Json = {};
      const required: string[] = [];
      for (const a of source) {
        const { named, list } = unwrapType(a.type);
        if (!isLeaf(named) || !NAME.test(a.name)) continue;
        properties[a.name] = list ? { type: 'array', items: scalarSchema(named) } : scalarSchema(named);
        if (isNonNullType(a.type) && a.defaultValue === undefined) required.push(a.name);
      }
      // A mutation that answers with the record itself, or with a payload that holds it (`ProductUpdate { product,
      // errors }`, as Saleor and Shopify answer), sits under that record's lookup.
      const held = isObjectType(rec.type) ? Object.values(rec.type.getFields()).map((x) => unwrapType(x.type)).filter((x) => !x.list && isObjectType(x.named) && lookupPath.has(x.named.name)) : [];
      const ownerType = isObjectType(rec.type) && lookupPath.has(rec.type.name) ? rec.type.name : held.length === 1 ? held[0]?.named.name : undefined;
      const owner = idArg === undefined || ownerType === undefined ? undefined : lookupPath.get(ownerType);
      const finalPath = idArg === undefined ? `/${f.name}` : owner === undefined ? `/${f.name}/{${idArg.name}}` : `${owner.replace(/\{[^}]+\}$/, `{${idArg.name}}`)}/${f.name}`;
      paths[finalPath] = {
        ...(obj(paths[finalPath]) ?? {}),
        post: {
          operationId: f.name, ...(f.description == null ? {} : { summary: f.description }),
          ...(idArg === undefined ? {} : { parameters: [param(idArg, 'path')] }),
          ...(Object.keys(properties).length === 0 ? {} : { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties, ...(required.length === 0 ? {} : { required }) } } } } }),
          responses, 'x-cordon-graphql': ext,
        },
      };
    }
  }
  return { openapi: '3.0.3', info: { title: 'GraphQL API', version: '1' }, paths, components: { schemas } };
}

/** The `x-cordon-graphql` of an operation, when it is a GraphQL one. */
export function graphqlOperation(op: unknown): GraphqlOperation | undefined {
  const g = obj(obj(op)?.['x-cordon-graphql']);
  if (g === undefined || (g.kind !== 'query' && g.kind !== 'mutation') || typeof g.field !== 'string' || typeof g.document !== 'string' || !Array.isArray(g.args)) return undefined;
  return g as unknown as GraphqlOperation;
}

// ---- Several APIs as one --------------------------------------------------------------------------------

export interface ApiPart {
  /** Operation names of this part start with `prefix.` (none for the main API). */
  readonly prefix?: string;
  /** The part's path prefix as the app calls it (its server's path, e.g. `/bff`), for the widget API map. */
  readonly basePath: string;
  readonly doc: Json;
}

const COMPONENT_REF = /^#\/components\/([A-Za-z]+)\/(.+)$/;

/**
 * The main API and the others Cordon calls (a BFF, third-party services) as one OpenAPI 3 document, for the
 * manifest generator, the contract check and the widget API map: each other API's operations are named
 * `prefix.operationId`, its components `prefix__Name`, and every path carries its API's path prefix.
 */
export function mergeApiDescriptions(parts: readonly ApiPart[]): Json {
  const paths: Record<string, Json> = {};
  const components: Record<string, Json> = {};
  for (const part of parts) {
    const p = part.prefix;
    const rename = (name: string) => (p === undefined ? name : `${p}__${name}`);
    const rewrite = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(rewrite);
      const o = obj(v);
      if (o === undefined) return v;
      const out: Json = {};
      for (const [k, x] of Object.entries(o)) {
        if (k === '$ref' && typeof x === 'string') {
          const m = COMPONENT_REF.exec(x);
          out[k] = m === null ? x : `#/components/${m[1] ?? ''}/${rename(m[2] ?? '')}`;
        } else out[k] = rewrite(x);
      }
      return out;
    };
    for (const [kind, entries] of Object.entries(obj(part.doc.components) ?? {})) {
      const into = (components[kind] ??= {});
      for (const [name, value] of Object.entries(obj(entries) ?? {})) into[rename(name)] = rewrite(value);
    }
    const base = part.basePath.replace(/\/+$/, '');
    for (const [path, item] of Object.entries(obj(part.doc.paths) ?? {})) {
      const pi = rewrite(item) as Json;
      const ops: Json = {};
      for (const [m, op] of Object.entries(pi)) {
        const o = obj(op);
        ops[m] = o !== undefined && typeof o.operationId === 'string' && p !== undefined ? { ...o, operationId: `${p}.${o.operationId}` } : op;
      }
      let key = `${base}${path}`;
      const taken = obj(paths[key]);
      if (taken !== undefined && Object.keys(ops).some((m) => m !== 'parameters' && Object.hasOwn(taken, m))) key = `/${p ?? 'api'}${key}`;
      paths[key] = { ...(obj(paths[key]) ?? {}), ...ops };
    }
  }
  return { openapi: '3.0.3', info: { title: 'APIs Cordon calls', version: '1' }, paths, components };
}

/** The path a document's first server sits under (`/v1` for `https://api.example.com/v1`), or ''. */
export function serverBasePath(doc: Json): string {
  const servers = Array.isArray(doc.servers) ? doc.servers : [];
  const url = obj(servers[0])?.url;
  if (typeof url !== 'string') return '';
  try {
    return new URL(url, 'https://x.invalid').pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}
