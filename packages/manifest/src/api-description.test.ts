// API descriptions other than OpenAPI 3: the same alerts API written in Swagger 2.0 and in GraphQL drafts
// the same manifest, and several APIs merge into one document with their operations named apart.
import { readFileSync } from 'node:fs';
import { buildSchema, introspectionFromSchema } from 'graphql';
import { describe, expect, it } from 'vitest';
import { generateManifest, graphqlOperation, loadApiDescription, loadManifest, mergeApiDescriptions, serverBasePath, swagger2ToOpenApi } from './index';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
type Json = Record<string, unknown>;
const at = (v: unknown, ...path: string[]): unknown => path.reduce<unknown>((cur, k) => (cur as Json | undefined)?.[k], v);
const body = (yaml: string) => yaml.split('\n').filter((l) => !l.startsWith('#')).join('\n');

describe('Swagger 2.0', () => {
  it('drafts exactly the manifest the same API in OpenAPI 3 drafts', () => {
    const swagger = loadApiDescription(fixture('alerts.swagger2.yaml'));
    expect(swagger.kind).toBe('swagger2');
    const a = generateManifest(loadApiDescription(fixture('alerts.openapi.yaml')).doc);
    const b = generateManifest(swagger.doc);
    expect(body(b.yaml)).toBe(body(a.yaml));
    expect(b.check).toEqual([]);
    expect(b.skipped).toEqual(a.skipped);
  });

  it('turns body and form parameters into request bodies, definitions into components, host into a server', () => {
    const doc = loadApiDescription(fixture('alerts.swagger2.yaml')).doc;
    expect(doc.openapi).toBe('3.0.3');
    expect(doc.servers).toEqual([{ url: 'https://api.watchpost.example' }]);
    expect(at(doc, 'paths', '/v2/alerts/{alertId}/resolve', 'post', 'requestBody')).toEqual({ required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Resolution' } } } });
    expect(at(doc, 'paths', '/v2/alerts/{alertId}', 'parameters')).toEqual([{ name: 'alertId', in: 'path', required: true, schema: { type: 'string' } }]);
    expect(at(doc, 'paths', '/v2/alerts', 'get', 'parameters')).toContainEqual({ name: 'severity', in: 'query', schema: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] } });
    expect(at(doc, 'components', 'schemas', 'Alert', 'properties', 'id')).toEqual({ type: 'string' });

    const form = swagger2ToOpenApi({
      swagger: '2.0', basePath: '/v1/', consumes: ['application/x-www-form-urlencoded'],
      paths: { '/charges': { post: { operationId: 'createCharge', parameters: [{ name: 'amount', in: 'formData', type: 'integer', required: true }, { name: 'memo', in: 'formData', type: 'string' }], responses: { 200: { description: 'ok', schema: { type: 'object', 'x-nullable': true } } } } } },
    });
    expect(form.servers).toEqual([{ url: '/v1' }]);
    expect(serverBasePath(form)).toBe('/v1');
    expect(at(form, 'paths', '/charges', 'post', 'requestBody')).toEqual({ content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties: { amount: { type: 'integer' }, memo: { type: 'string' } }, required: ['amount'] } } } });
    expect(at(form, 'paths', '/charges', 'post', 'responses', '200', 'content', 'application/json', 'schema')).toEqual({ type: 'object', nullable: true });
  });
});

describe('GraphQL', () => {
  const sdl = fixture('alerts.graphql');

  it('drafts a manifest from the schema: a list from the connection, a lookup by id, actions from the mutations', () => {
    const d = loadApiDescription(sdl);
    expect(d.kind).toBe('graphql');
    const draft = generateManifest(d.doc);
    expect(draft.check).toEqual([]);
    const yaml = draft.yaml;
    expect(yaml).toMatch(/source:\n\s+op: alerts\n\s+params:\n\s+- severity\n\s+- status\n\s+lookup:\n\s+op: alert\n/);
    expect(yaml).toContain('op: resolveAlert');
    expect(yaml).toContain('op: assignAlert');
    // A field that needs an argument (history) is never selected, so it is neither a field nor withheld.
    expect(yaml).not.toContain('history');
  });

  it('writes the document Cordon sends, with every argument a variable and the connection unwrapped', () => {
    const doc = loadApiDescription(sdl).doc;
    const list = graphqlOperation(at(doc, 'paths', '/alerts', 'get'));
    expect(list).toEqual({
      kind: 'query', field: 'alerts', args: ['severity', 'status', 'first'], unwrap: 'nodes',
      document: 'query Cordon_alerts($severity: Severity, $status: AlertStatus, $first: Int = 50) { alerts(severity: $severity, status: $status, first: $first) { nodes { id title severity status assignee_email source_ip created_at tags } } }',
    });
    expect(graphqlOperation(at(doc, 'paths', '/alert/{alertId}', 'get'))).toMatchObject({ kind: 'query', field: 'alert', idArg: 'alertId', args: ['alertId'] });
    const resolve = graphqlOperation(at(doc, 'paths', '/alert/{alertId}/resolveAlert', 'post'));
    expect(resolve).toMatchObject({ kind: 'mutation', field: 'resolveAlert', idArg: 'alertId', input: 'input', args: ['alertId', 'input'] });
    expect(resolve?.document).toBe('mutation Cordon_resolveAlert($alertId: ID!, $input: ResolveAlertInput!) { resolveAlert(alertId: $alertId, input: $input) { id title severity status assignee_email source_ip created_at tags } }');
    expect(at(doc, 'paths', '/alert/{alertId}/resolveAlert', 'post', 'requestBody', 'content', 'application/json', 'schema')).toEqual({
      type: 'object', properties: { resolution: { type: 'string', enum: ['true_positive', 'false_positive', 'duplicate'] }, note: { type: 'string' } }, required: ['resolution'],
    });
    // Without an input object, the mutation's own arguments are the action's inputs.
    expect(at(doc, 'paths', '/alert/{alertId}/assignAlert', 'post', 'requestBody', 'content', 'application/json', 'schema')).toEqual({ type: 'object', properties: { assignee: { type: 'string' } }, required: ['assignee'] });
  });

  it('reads the JSON an introspection query returns the same as the schema file', () => {
    const fromSdl = loadApiDescription(sdl).doc;
    const introspection = introspectionFromSchema(buildSchema(sdl));
    expect(loadApiDescription(JSON.stringify({ data: introspection })).doc).toEqual(fromSdl);
    expect(loadApiDescription(JSON.stringify(introspection)).doc).toEqual(fromSdl);
  });

  it('unwraps edges { node } connections too', () => {
    const doc = loadApiDescription('type Repo { id: ID! name: String! } type RepoEdge { node: Repo } type RepoConnection { edges: [RepoEdge] } type Query { repos(after: String): RepoConnection }').doc;
    expect(graphqlOperation(at(doc, 'paths', '/repos', 'get'))).toMatchObject({ unwrap: 'edges', document: 'query Cordon_repos($after: String) { repos(after: $after) { edges { node { id name } } } }' });
  });
});

describe('several APIs as one', () => {
  it('names the other APIs\' operations name.operationId, keeps their components apart, and serves each under its path', () => {
    const main = loadApiDescription(fixture('alerts.openapi.yaml')).doc;
    const bff = loadApiDescription(fixture('alerts.swagger2.yaml')).doc;
    const merged = mergeApiDescriptions([{ basePath: '', doc: main }, { prefix: 'bff', basePath: '/bff', doc: bff }]);
    expect(at(merged, 'paths', '/v2/alerts', 'get', 'operationId')).toBe('listAlerts');
    expect(at(merged, 'paths', '/bff/v2/alerts', 'get', 'operationId')).toBe('bff.listAlerts');
    expect(at(merged, 'paths', '/bff/v2/alerts/{alertId}/resolve', 'post', 'requestBody', 'content', 'application/json', 'schema')).toEqual({ $ref: '#/components/schemas/bff__Resolution' });
    expect(Object.keys(at(merged, 'components', 'schemas') as Json).sort()).toEqual(['Alert', 'Resolution', 'bff__Alert', 'bff__Resolution']);
    // Two APIs on the same path keep both.
    const same = mergeApiDescriptions([{ basePath: '', doc: main }, { prefix: 'mirror', basePath: '', doc: main }]);
    expect(at(same, 'paths', '/mirror/v2/alerts', 'get', 'operationId')).toBe('mirror.listAlerts');
  });

  it('refuses what is not an API description', () => {
    expect(() => loadApiDescription('just: yaml')).toThrow(/not an API description/);
    expect(() => loadApiDescription('[1, 2]')).toThrow(/not an API description/);
  });
});

describe('GraphQL written like Saleor\'s', () => {
  const sdl = `
    type Product { id: ID! name: String! }
    type ProductError { field: String message: String }
    type ProductCountableEdge { node: Product! }
    type ProductCountableConnection { edges: [ProductCountableEdge!]! }
    input ProductInput { name: String }
    type ProductUpdate { product: Product errors: [ProductError!]! }
    type ProductDelete { product: Product errors: [ProductError!]! }
    type Query { products(search: String, first: Int): ProductCountableConnection product(id: ID, slug: String): Product }
    type Mutation { productUpdate(id: ID, externalReference: String, input: ProductInput!): ProductUpdate productDelete(id: ID): ProductDelete }
  `;
  const doc = loadApiDescription(sdl).doc as { paths: Record<string, Record<string, { 'x-cordon-graphql': { document: string; idArg?: string; input?: string; inputFields?: string[] } }>> };

  it('reads a record by an optional id, puts payload mutations under it, and pages connections', () => {
    expect(Object.keys(doc.paths).sort()).toEqual(['/product/{id}', '/product/{id}/productDelete', '/product/{id}/productUpdate', '/products']);
    const update = doc.paths['/product/{id}/productUpdate']!.post!['x-cordon-graphql'];
    expect(update).toMatchObject({ idArg: 'id', input: 'input', inputFields: ['name'] });
    expect(doc.paths['/products']!.get!['x-cordon-graphql'].document).toContain('$first: Int = 50');
  });

  it('drafts the delete as needing approval, though GraphQL sends it as a POST', () => {
    const g = generateManifest(doc);
    const w = loadManifest(g.yaml).widgets.products!;
    expect(w.lookup?.op).toBe('product');
    expect(w.actions.product_delete).toMatchObject({ default: 'approval', agents: 'never' });
    expect(w.actions.product_update).toMatchObject({ default: 'allow' });
  });
});
