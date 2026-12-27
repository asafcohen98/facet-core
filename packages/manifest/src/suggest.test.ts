// From the queries a lifted GraphQL page sends, the manifest gets the fields the page reads and its background
// reads, with the generator's safe defaults; writes no action maps are left to a person.
import { describe, expect, it } from 'vitest';
import { loadManifest } from './index';
import { suggestFromCalls } from './suggest';

const sdl = `
type Query { warehouses(first: Int): WarehouseCountableConnection  shop: Shop!  channels: [Channel!] }
type Mutation { warehouseDelete(id: ID!): WarehouseDelete }
type WarehouseDelete { errors: [String!] }
type WarehouseCountableConnection { edges: [WarehouseCountableEdge!]! totalCount: Int }
type WarehouseCountableEdge { node: Warehouse! }
type Warehouse { id: ID! name: String! email: String! privateMetadata: [Meta!]! address: Address! shippingZones(first: Int): ZoneConnection! }
type Meta { key: String! value: String! }
type Address { city: String! country: Country! }
type Country { code: String! }
type ZoneConnection { edges: [ZoneEdge!]! }
type ZoneEdge { node: Zone! }
type Zone { id: ID! channels: [Channel!]! }
type Shop { id: ID! name: String! limits: Limits! }
type Limits { channels: Int }
type Channel { id: ID! name: String! }
`;
const manifestText = `version: 1
widgets:
  warehouses:
    title: Warehouses
    kind: table
    source: { op: warehouses }
    withheld: [address, shippingZones, privateMetadata]
    requires: { permission: "warehouses:read" }
    fields:
      name: { label: Name }
`;
const body = (query: string, operationName?: string) => JSON.stringify({ query, variables: {}, ...(operationName === undefined ? {} : { operationName }) });
const calls = [
  { method: 'POST', path: '/graphql/', body: body('query WarehouseList { warehouses(first: 20) { edges { node { ...Row } } totalCount } } fragment Row on Warehouse { __typename id name email privateMetadata { key } address { city country { code } } shippingZones(first: 100) { edges { node { id channels { id } } } } }', 'WarehouseList') },
  { method: 'POST', path: '/graphql/', body: body('query Limits { shop { id limits { channels } } channels { id name } }') },
  { method: 'POST', path: '/graphql/', body: body('mutation { warehouseDelete(id: "W1") { errors } }') },
  { method: 'GET', path: '/static/logo.svg' },
];

describe('manifest:suggest', () => {
  const s = suggestFromCalls({ manifestText, apiText: sdl, calls });
  const m = loadManifest(s.yaml);

  it("adds the fields the page reads to its widget, with safe defaults, and leaves out the private ones", () => {
    const w = m.widgets.warehouses!;
    expect(Object.keys(w.fields)).toEqual(['name', 'email', 'address.city', 'address.country.code', 'shippingZones.edges[].node.id', 'shippingZones.edges[].node.channels[].id']);
    expect(w.fields.email).toMatchObject({ show: { roles: ['admin'] }, otherwise: 'mask' });
    expect(w.fields['address.city']).toMatchObject({ label: 'Address city', otherwise: 'hide' });
    // The parts now mapped are no longer withheld as a whole; the private one stays withheld.
    expect(w.withheld).toEqual(['privateMetadata']);
    expect(s.review.map((r) => r.message).join('\n')).toMatch(/privateMetadata\[\]\.key, which looks private/);
  });

  it('drafts each other read as a background read with only the fields the page selects', () => {
    expect(m.context.shop).toEqual({ label: 'Shop', source: { op: 'shop', params: [] }, fields: ['id', 'limits.channels'], requires: {} });
    expect(m.context.channels?.fields).toEqual(['id', 'name']);
  });

  it('lists a write no action maps for a person, and changes nothing when there is nothing to add', () => {
    expect(s.review.some((r) => r.path === 'mutation warehouseDelete')).toBe(true);
    const again = suggestFromCalls({ manifestText: s.yaml, apiText: sdl, calls });
    expect(again.added).toEqual([]);
    expect(again.yaml).toBe(s.yaml);
  });
});
