// A lifted page reads background settings around its main list (the shop's limits, the channels). The
// manifest's `context` lists which reads and which fields: Cordon asks the backend for only those fields,
// passes only those, checks each read against its `requires`, and logs it.
import { createMockFlags, DEMO_FLAGS, opsFromOpenApi, type ReadOptions } from '@facet/adapters';
import { generateManifest, loadApiDescription, loadGraphqlSchema, loadManifest } from '@facet/manifest';
import { buildProxy, createDemoStack } from '@facet/proxy';
import { describe, expect, it } from 'vitest';
import { graphqlBridge } from './graphql-bridge';
import { HTTP_TOOL } from './http-bridge';
import { PayloadCache, VIEW_META, httpProxyClient } from './mcp';
import { buildServer } from './server';
import { connectTestClient, injectFetch } from './testing';

const sdl = `
type Query { warehouses(first: Int): WarehouseCountableConnection  shop: Shop!  channels: [Channel!]  orders(first: Int): [Order!] }
type Shop { id: ID! name: String! useLegacyShippingZoneStockAvailability: Boolean! limits: LimitInfo! companyAddress: Address }
type LimitInfo { currentUsage: Limits! allowedUsage: Limits! }
type Limits { channels: Int warehouses: Int }
type Address { city: String! }
type Channel { id: ID! name: String! slug: String! currencyCode: String! }
type Order { id: ID! total: Float! }
type WarehouseCountableConnection { edges: [WarehouseCountableEdge!]! totalCount: Int }
type WarehouseCountableEdge { node: Warehouse! }
type Warehouse { id: ID! name: String! }
`;
const doc = loadApiDescription(sdl).doc;
const manifestText = `${generateManifest(doc).yaml.replace('warehouses:read', 'invoices:read')}
context:
  shop:
    label: Shop settings
    source: { op: shop }
    fields: [id, useLegacyShippingZoneStockAvailability, limits.currentUsage.channels, limits.allowedUsage.channels]
  channels:
    label: Channels
    source: { op: channels }
    fields: [id, name]
    requires: { permission: "refunds:create" }
`;
const manifest = loadManifest(manifestText);
const shop = { id: 'U2hvcDox', name: 'Shop Inc', useLegacyShippingZoneStockAvailability: false, limits: { currentUsage: { channels: 2, warehouses: 3 }, allowedUsage: { channels: null, warehouses: null } }, companyAddress: { city: 'Austin' } };
const channels = [{ id: 'Q2g6MQ==', name: 'US', slug: 'us', currencyCode: 'USD' }, { id: 'Q2g6Mg==', name: 'EU', slug: 'eu', currencyCode: 'EUR' }];
const asked: { op: string; fields?: readonly string[] | undefined }[] = [];
const backend = {
  read: async (op: string, _params: Readonly<Record<string, string>>, _ctx: unknown, opts?: ReadOptions) => {
    asked.push({ op, fields: opts?.fields });
    return op === 'shop' ? shop : op === 'channels' ? channels : op === 'orders' ? [{ id: 'O1', total: 9 }] : [{ id: 'W1', name: 'Americas' }];
  },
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
  return async (query: string, variables: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name: HTTP_TOOL, arguments: { method: 'POST', path: '/graphql/', body: JSON.stringify({ query, variables }), view } });
    const sc = res.structuredContent as { status: number; body?: string };
    return { status: sc.status, ...(JSON.parse(sc.body ?? '{}') as { data?: Record<string, unknown>; errors?: { message: string; path: string[] }[] }) };
  };
}

// Saleor's own queries, as its dashboard sends them.
const LIMITS = `
  query RefreshLimits($channels: Boolean!, $warehouses: Boolean!) { shop { ...ShopLimit } }
  fragment ShopLimit on Shop { limits { currentUsage { ...LimitInfo } allowedUsage { ...LimitInfo } } }
  fragment LimitInfo on Limits { channels @include(if: $channels) warehouses @include(if: $warehouses) }
`;

describe('context reads from a lifted page', () => {
  it('passes only the listed fields of the shop, asks the backend for only those, and logs the read', async () => {
    const q = await asApp('sam@northwind');
    asked.length = 0;
    const r = await q(LIMITS, { channels: true, warehouses: true });
    expect(r.status).toBe(200);
    // The listed limit passes; the one not listed (warehouses) is null, as a field Cordon does not hold.
    expect(r.data).toEqual({ shop: { limits: { currentUsage: { channels: 2, warehouses: null }, allowedUsage: { channels: null, warehouses: null } } } });
    expect(r.errors).toBeUndefined();
    expect(asked).toEqual([{ op: 'shop', fields: ['id', 'useLegacyShippingZoneStockAvailability', 'limits.currentUsage.channels', 'limits.allowedUsage.channels'] }]);
    const other = await q('query { shop { id name useLegacyShippingZoneStockAvailability companyAddress { city } } }');
    expect(other.data).toEqual({ shop: { id: 'U2hvcDox', name: null, useLegacyShippingZoneStockAvailability: false, companyAddress: null } });

    const log = (await engine.audit('northwind')).filter((e) => e.kind === 'context');
    expect(log.at(-1)).toMatchObject({ widget: 'context:shop', outcome: 'viewed', actor: { userId: 'sam@northwind' }, context: { from: 'warehouses' } });
    const sent = await engine.snapshot(log.at(-1)!.snapshot!);
    expect(JSON.stringify(sent)).not.toContain('Shop Inc');
    expect(JSON.stringify(sent)).not.toContain('Austin');
  });

  it("checks each read against the entry's requires, and refuses what the manifest does not list", async () => {
    const sam = await asApp('sam@northwind');
    const ok = await sam('query { channels { id name slug } list: warehouses(first: 1) { totalCount } }');
    expect(ok.errors).toBeUndefined();
    expect(ok.data).toEqual({ channels: [{ id: 'Q2g6MQ==', name: 'US', slug: null }, { id: 'Q2g6Mg==', name: 'EU', slug: null }], list: { totalCount: 1 } });

    const vera = await asApp('vera@northwind');
    const no = await vera('query { channels { id name } }');
    expect(no.data).toEqual({ channels: null });
    expect(no.errors?.[0]?.path).toEqual(['channels']);
    const log = (await engine.audit('northwind')).filter((e) => e.kind === 'context' && e.actor.userId === 'vera@northwind');
    expect(log.at(-1)).toMatchObject({ widget: 'context:channels', outcome: 'unavailable', rule: 'permission:refunds:create' });

    const orders = await sam('query { orders(first: 5) { id total } }');
    expect(orders.data).toEqual({ orders: null });
    expect(orders.errors?.[0]?.message).toMatch(/cannot reach orders/);
  });
});
