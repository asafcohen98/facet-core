// Fields inside a record (its address, its shipping zones and their channels) are fields of their own:
// the generator drafts them, the Render Gate decides each for this person, and a lifted app gets them back
// where its API keeps them.
import { createMockFlags, DEMO_FLAGS, opsFromOpenApi } from '@facet/adapters';
import { generateManifest, loadApiDescription, loadGraphqlSchema, loadManifest } from '@facet/manifest';
import { buildProxy, createDemoStack } from '@facet/proxy';
import { describe, expect, it } from 'vitest';
import { graphqlBridge } from './graphql-bridge';
import { HTTP_TOOL } from './http-bridge';
import { PayloadCache, VIEW_META, httpProxyClient } from './mcp';
import { buildServer } from './server';
import { connectTestClient, injectFetch } from './testing';

const sdl = `
type Query { warehouses(first: Int): WarehouseCountableConnection }
type WarehouseCountableConnection { edges: [WarehouseCountableEdge!]! totalCount: Int }
type WarehouseCountableEdge { node: Warehouse! }
type Warehouse { id: ID! name: String! address: Address! shippingZones(first: Int): ShippingZoneCountableConnection! }
type Address { city: String! phone: String country: Country! }
type Country { code: String! }
type ShippingZoneCountableConnection { edges: [ShippingZoneCountableEdge!]! totalCount: Int }
type ShippingZoneCountableEdge { node: ShippingZone! }
type ShippingZone { id: ID! name: String! channels: [Channel!]! }
type Channel { id: ID! slug: String! }
`;
const doc = loadApiDescription(sdl).doc;
const generated = generateManifest(doc);
// Sam's role sees what the draft gives "admin" (the address looks personal, so it starts hidden).
const manifestText = generated.yaml.replace('warehouses:read', 'invoices:read').replace(/- admin/g, '- support');
const manifest = loadManifest(manifestText);
const rows = [
  { id: 'W1', name: 'Americas', address: { city: 'Austin', phone: '+1 555', country: { code: 'US' } }, shippingZones: { totalCount: 2, edges: [{ node: { id: 'Z1', name: 'US', channels: [{ id: 'C1', slug: 'us' }] } }, { node: { id: 'Z2', name: 'CA', channels: [] } }] } },
];
const asked: string[] = [];
const backend = {
  read: async (op: string) => { asked.push(op); return rows; },
  execute: async () => ({ ok: true, status: 200, body: null }),
};
const { engine, demo } = await createDemoStack({ manifestText, openapiText: JSON.stringify(doc), backend, flags: { adapter: createMockFlags(DEMO_FLAGS), write: async () => undefined } });
const proxy = await buildProxy({ engine, demo });
const mcp = buildServer({}, {
  deps: { manifest, proxy: httpProxyClient('http://proxy.internal', injectFetch(proxy)), cache: new PayloadCache(), appHtml: () => '', graphql: graphqlBridge(loadGraphqlSchema(sdl)!, opsFromOpenApi(doc), manifest) },
  allowedOrigins: [],
});
const tokenFor = async (userId: string) => ((await proxy.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;
async function asApp(userId: string) {
  const client = await connectTestClient(mcp, await tokenFor(userId));
  const opened = await client.callTool({ name: 'warehouses', arguments: {} });
  const view = opened._meta?.[VIEW_META] as string;
  return async (query: string) => {
    const res = await client.callTool({ name: HTTP_TOOL, arguments: { method: 'POST', path: '/graphql/', body: JSON.stringify({ query }), view } });
    return JSON.parse((res.structuredContent as { body?: string }).body ?? '{}') as { data?: Record<string, unknown>; errors?: unknown[] };
  };
}
const QUERY = `query { warehouses(first: 20) { edges { node { id name address { city country { code } } shippingZones(first: 100) { totalCount edges { node { id name channels { id slug } } } } } } } }`;

describe('fields inside a record', () => {
  it('drafts each plain value inside the record as a field, and asks the backend for the connection it holds', () => {
    const w = manifest.widgets.warehouses!;
    expect(Object.keys(w.fields)).toEqual(expect.arrayContaining(['address.city', 'address.country.code', 'shippingZones.edges[].node.name', 'shippingZones.edges[].node.channels[].slug', 'shippingZones.totalCount']));
    expect(w.fields['address.city']).toMatchObject({ label: 'Address city', show: { roles: ['support'] }, otherwise: 'hide' });
    expect(w.fields['shippingZones.edges[].node.name']).toMatchObject({ label: 'Shipping zones name' });
    expect(w.withheld).toEqual([]);
    const op = opsFromOpenApi(doc).warehouses;
    expect(op?.graphql?.document).toContain('shippingZones(first: 100) { edges { node { id name channels { id slug } } } totalCount }');
  });

  it('answers the app in its own shape, lists and all, and hides the address from a person whose role may not see it', async () => {
    const sam = await asApp('sam@northwind');
    const r = await sam(QUERY);
    expect(r.errors).toBeUndefined();
    const node = (r.data?.warehouses as { edges: { node: Record<string, unknown> }[] }).edges[0]?.node;
    expect(node).toEqual({
      id: 'W1', name: 'Americas', address: { city: 'Austin', country: { code: 'US' } },
      shippingZones: { totalCount: 2, edges: [{ node: { id: 'Z1', name: 'US', channels: [{ id: 'C1', slug: 'us' }] } }, { node: { id: 'Z2', name: 'CA', channels: [] } }] },
    });

    const vera = await asApp('vera@northwind');
    const v = await vera(QUERY);
    const hidden = (v.data?.warehouses as { edges: { node: Record<string, unknown> }[] }).edges[0]?.node;
    // The city and country are hidden from her; the phone inside the address is masked, so only it remains.
    expect(hidden?.address).toEqual({ city: null, country: { code: null } });
    expect(hidden?.name).toBe('Americas');
  });
});
