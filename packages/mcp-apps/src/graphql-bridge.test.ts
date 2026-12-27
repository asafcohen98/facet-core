// A lifted app that talks GraphQL: its own queries (fragments, aliases, @include, __typename, a connection)
// reach Cordon through facet_http, and Cordon answers each root field the manifest maps through the gates,
// in the shape the query asks, with only the fields this person may see.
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
type Query { warehouses(first: Int, after: String, search: String): WarehouseCountableConnection  warehouse(id: ID!): Warehouse  shop: Shop! }
type Mutation { warehouseUpdate(id: ID!, input: WarehouseUpdateInput!): WarehouseUpdate }
type Shop { name: String! }
type WarehouseCountableConnection { edges: [WarehouseCountableEdge!]! pageInfo: PageInfo! totalCount: Int }
type WarehouseCountableEdge { node: Warehouse! cursor: String! }
type PageInfo { hasNextPage: Boolean! hasPreviousPage: Boolean! startCursor: String endCursor: String }
type Warehouse { id: ID! name: String! email: String! companyName: String! address: Address! }
type Address { id: ID! city: String! }
input WarehouseUpdateInput { name: String email: String }
type WarehouseUpdate { warehouse: Warehouse errors: [WarehouseError!]! }
type WarehouseError { field: String message: String }
`;

const doc = loadApiDescription(sdl).doc;
// The generator's draft, with its permissions renamed to ones the demo's people hold, and the update let
// through from a lifted widget without an approval step (by default a person approves it).
const manifestText = generateManifest(doc).yaml.replace('warehouses:read', 'invoices:read').replace('warehouses:warehouse_update', 'refunds:create').replace('agents: approval', 'agents: allow\n        lifted: allow');
const manifest = loadManifest(manifestText);
const warehouses = [
  { id: 'V2FyZWhvdXNlOjE=', name: 'Americas', email: 'us@shop.example', companyName: 'Shop Inc', address: { id: 'A1', city: 'Austin' } },
  { id: 'V2FyZWhvdXNlOjI=', name: 'Europe', email: 'eu@shop.example', companyName: 'Shop GmbH', address: { id: 'A2', city: 'Berlin' } },
];
const backend = {
  read: async (op: string, params: Readonly<Record<string, string>>) => (op === 'warehouses' ? warehouses : warehouses.find((w) => w.id === params.id)),
  execute: async (_op: string, input: Readonly<Record<string, unknown>>) => {
    const w = warehouses.find((x) => x.id === input.id);
    if (w !== undefined && typeof input.name === 'string') w.name = input.name;
    return { ok: true, status: 200, body: { warehouse: w, errors: [] } };
  },
};
const { engine, demo } = await createDemoStack({ manifestText, openapiText: JSON.stringify(doc), backend, flags: { adapter: createMockFlags(DEMO_FLAGS), write: async () => undefined } });
const proxy = await buildProxy({ engine, demo });
const ops = opsFromOpenApi(doc);
const mcp = buildServer({}, {
  deps: { manifest, proxy: httpProxyClient('http://proxy.internal', injectFetch(proxy)), cache: new PayloadCache(), appHtml: () => '', graphql: graphqlBridge(loadGraphqlSchema(sdl)!, ops, manifest) },
  allowedOrigins: [],
});
const tokenFor = async (userId: string) => ((await proxy.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;

async function asApp(userId: string) {
  const client = await connectTestClient(mcp, await tokenFor(userId));
  const opened = await client.callTool({ name: 'warehouses', arguments: {} });
  const view = opened._meta?.[VIEW_META] as string;
  return async (query: string, variables: Record<string, unknown> = {}, operationName?: string) => {
    const res = await client.callTool({ name: HTTP_TOOL, arguments: { method: 'POST', path: '/graphql/', body: JSON.stringify({ query, variables, ...(operationName === undefined ? {} : { operationName }) }), view } });
    const sc = res.structuredContent as { status: number; body?: string };
    return { status: sc.status, ...(JSON.parse(sc.body ?? '{}') as { data?: Record<string, unknown>; errors?: { message: string; path: string[] }[] }) };
  };
}

const LIST = `
  query WarehouseList($first: Int, $withAddress: Boolean = false) {
    list: warehouses(first: $first) {
      __typename
      edges { node { ...Row } }
      pageInfo { hasNextPage endCursor }
      totalCount
    }
    shop { name }
  }
  fragment Row on Warehouse { __typename id name email companyName address @include(if: $withAddress) { city } }
`;

describe('a lifted GraphQL app through Cordon', () => {
  it("answers the app's own query in its shape, with only the fields this person may see, and refuses the fields the manifest does not map", async () => {
    const q = await asApp('sam@northwind');
    const r = await q(LIST, { first: 20, withAddress: true });
    expect(r.status).toBe(200);
    const list = r.data?.list as { __typename: string; edges: { node: Record<string, unknown> }[]; pageInfo: Record<string, unknown>; totalCount: number };
    expect(list.__typename).toBe('WarehouseCountableConnection');
    expect(list.totalCount).toBe(2);
    expect(list.pageInfo).toEqual({ hasNextPage: false, endCursor: 'V2FyZWhvdXNlOjI=' });
    // Sam is not an admin: the email is masked, and the address (always there, says the schema) comes back empty.
    expect(list.edges[0]?.node).toEqual({ __typename: 'Warehouse', id: 'V2FyZWhvdXNlOjE=', name: 'Americas', email: expect.not.stringContaining('us@shop.example'), companyName: 'Shop Inc', address: { city: null } });
    expect(r.data?.shop).toBeNull();
    expect(r.errors).toEqual([{ message: 'Cordon does not answer shop inside an agent: the manifest does not map it.', path: ['shop'] }]);
    // @include(if: false) leaves the field out, as GraphQL does.
    const without = await q(LIST, { first: 20 });
    expect(Object.keys((without.data?.list as { edges: { node: object }[] }).edges[0]!.node)).not.toContain('address');
  });

  it('answers a record shown to this person, and runs a mutation through the Action Gate', async () => {
    const q = await asApp('sam@northwind');
    const one = await q('query One($id: ID!) { warehouse(id: $id) { id name } }', { id: 'V2FyZWhvdXNlOjI=' });
    expect(one.data).toEqual({ warehouse: { id: 'V2FyZWhvdXNlOjI=', name: 'Europe' } });
    const up = await q('mutation Up($id: ID!, $input: WarehouseUpdateInput!) { warehouseUpdate(id: $id, input: $input) { errors { message } warehouse { id name } } }', { id: 'V2FyZWhvdXNlOjI=', input: { name: 'Europe (via Cordon)' } });
    expect(up.errors).toBeUndefined();
    expect(up.data).toEqual({ warehouseUpdate: { errors: [], warehouse: { id: 'V2FyZWhvdXNlOjI=', name: 'Europe (via Cordon)' } } });
    expect(warehouses[1]?.name).toBe('Europe (via Cordon)');
  });

  it("refuses the mutation for a person without the action's permission, and a query that does not parse", async () => {
    const q = await asApp('vera@northwind');
    const up = await q('mutation { warehouseUpdate(id: "V2FyZWhvdXNlOjE=", input: { name: "x" }) { errors { message } } }');
    expect(up.data).toEqual({ warehouseUpdate: null });
    expect(up.errors?.[0]?.message).toMatch(/not available to you/);
    expect(warehouses[0]?.name).toBe('Americas');
    const bad = await q('query { warehouses { ');
    expect(bad.status).toBe(400);
  });
});
