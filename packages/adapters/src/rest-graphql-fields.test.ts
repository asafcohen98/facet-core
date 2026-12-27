// A context read asks a GraphQL backend for only the fields the manifest lists.
import { describe, expect, it } from 'vitest';
import { createRestBackend, graphqlDocumentFor, type GraphqlCall } from './index';

const shop: GraphqlCall = { kind: 'query', field: 'shop', document: 'query Cordon_shop { shop { id name limits { currentUsage { channels warehouses } allowedUsage { channels warehouses } } } }', args: [] };
const list: GraphqlCall = { kind: 'query', field: 'channels', document: 'query Cordon_channels($first: Int = 50) { channels(first: $first) { nodes { id name slug } } }', args: ['first'], unwrap: 'nodes' };
const warehouses: GraphqlCall = {
  kind: 'query', field: 'warehouses', args: ['first'], unwrap: 'edges',
  document: 'query Cordon_warehouses($first: Int = 50) { warehouses(first: $first) { edges { node { id name privateMetadata { key value } address { city phone country { code country } } shippingZones(first: 100) { edges { node { id name channels { id slug } } } totalCount } } } } }',
};

describe('graphqlDocumentFor', () => {
  it("keeps only the listed paths of Cordon's own document, inside a connection's nodes, keeping the arguments", () => {
    expect(graphqlDocumentFor(shop, ['id', 'limits.currentUsage.channels', 'limits.allowedUsage.channels'])).toBe('query Cordon_shop { shop { id limits { currentUsage { channels } allowedUsage { channels } } } }');
    expect(graphqlDocumentFor(list, ['id', 'name'])).toBe('query Cordon_channels($first: Int = 50) { channels(first: $first) { nodes { id name } } }');
  });
  it('reaches fields inside the record, through the lists and connections it holds, and keeps a whole object a path names', () => {
    expect(graphqlDocumentFor(warehouses, ['id', 'name', 'address.city', 'shippingZones.edges[].node.channels[].id', 'shippingZones.totalCount']))
      .toBe('query Cordon_warehouses($first: Int = 50) { warehouses(first: $first) { edges { node { id name address { city } shippingZones(first: 100) { edges { node { channels { id } } } totalCount } } } } }');
    expect(graphqlDocumentFor(warehouses, ['id', 'address'])).toBe('query Cordon_warehouses($first: Int = 50) { warehouses(first: $first) { edges { node { id address { city phone country { code country } } } } } }');
  });
  it('leaves a document it did not write, or a path that is not plain, to the original', () => {
    expect(graphqlDocumentFor({ ...shop, document: 'query X { other { id } }' }, ['id'])).toBeUndefined();
    expect(graphqlDocumentFor(shop, ['id } secret {'])).toBeUndefined();
    expect(graphqlDocumentFor(shop, [])).toBeUndefined();
  });
  it('sends the narrowed document when the read names fields', async () => {
    const sent: string[] = [];
    const backend = createRestBackend({
      baseUrl: 'https://api.example/graphql', serviceKey: 'k', ops: { shop: { method: 'POST', path: '', graphql: shop } },
      fetch: async (_url, init) => {
        sent.push((JSON.parse(String(init?.body)) as { query: string }).query);
        return new Response(JSON.stringify({ data: { shop: { id: 'S1' } } }), { headers: { 'content-type': 'application/json' } });
      },
    });
    const ctx = { tenantId: 't', userId: 'u', requestId: 'r' };
    await backend.read('shop', {}, ctx, { fields: ['id'] });
    await backend.read('shop', {}, ctx);
    expect(sent).toEqual(['query Cordon_shop { shop { id } }', shop.document]);
  });
});
