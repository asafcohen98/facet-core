// A manifest drafted from the backend's OpenAPI file runs as it is, and safely: the company's people see
// their records, restricted fields stay restricted, and no action shows until the company names the
// permission for it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import type { UiView } from '@facet/contract';
import { generateManifest } from '@facet/manifest';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { buildProxy, createDemoStack } from './index';

const openapiText = readFileSync(fileURLToPath(new URL('../../../apps/billing-api/openapi.yaml', import.meta.url)), 'utf8');
const draft = generateManifest(parse(openapiText));
const mem = createMockFlags(DEMO_FLAGS);
const stack = await createDemoStack({ manifestText: draft.yaml, openapiText, backend: createMockBilling(), flags: { adapter: mem, write: async () => undefined } });
const app = await buildProxy({ engine: stack.engine, demo: stack.demo });
const token = async (userId: string) => ((await app.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;

describe('a generated manifest', () => {
  it('renders the records, keeps restricted fields restricted, and offers no action yet', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/render', headers: { authorization: `Bearer ${await token('sam@northwind')}` }, payload: { widget: 'invoices', params: { customer: 'LUMEN-114' } } });
    expect(res.statusCode).toBe(200);
    const p = (res.json() as { payload: UiView }).payload;
    expect(p.rows.map((r) => r.values.number)).toContain('NW-1001');
    expect(p.rows[0]?.values.contact_email).toBe('••••••');
    expect(p.fields.some((f) => f.key === 'card_last4')).toBe(false);
    expect(p.rows.every((r) => r.actions.length === 0)).toBe(true);
  });
});

describe('an API that wraps its answers', () => {
  // `{ "data": [...] }` and `{ "data": {...} }`, as Stripe, Asana and many others answer.
  const wrappedManifest = `
version: 1
widgets:
  invoices:
    title: Invoices
    kind: table
    source: { op: listInvoices, items: data }
    lookup: { op: getInvoice, record: data }
    requires: { permission: "invoices:read" }
    fields:
      number: { label: Invoice, toModel: true }
      amountDue: { label: Due, format: currency }
    actions:
      void:
        label: Void
        execute: { op: voidInvoice }
        requires: { permission: "refunds:create" }
        rules:
          - id: nothing-due
            when: [{ field: record.amountDue, op: eq, value: 0 }]
            decision: block
            reason: Nothing is due on this invoice.
        default: allow
`;
  const records = [{ id: 'i1', number: 'W-1', amountDue: 40 }, { id: 'i2', number: 'W-2', amountDue: 0 }];
  const executed: string[] = [];
  const backend = {
    read: async (op: string, params: Readonly<Record<string, string>>) => (op === 'listInvoices' ? { data: records, has_more: false } : { data: records.find((r) => r.id === params.id) }),
    execute: async (_op: string, input: Readonly<Record<string, unknown>>) => { executed.push(String(input.id)); return { ok: true, status: 200, body: {} }; },
  };

  it('shows the list inside the wrapper and checks rules against the record inside it, at render and again before acting', async () => {
    const s = await createDemoStack({ manifestText: wrappedManifest, backend, flags: { adapter: createMockFlags(DEMO_FLAGS), write: async () => undefined } });
    const a = await buildProxy({ engine: s.engine, demo: s.demo });
    const tok = ((await a.inject({ method: 'POST', url: '/demo/token', payload: { userId: 'sam@northwind' } })).json() as { token: string }).token;
    const res = await a.inject({ method: 'POST', url: '/v1/render', headers: { authorization: `Bearer ${tok}` }, payload: { widget: 'invoices', params: {} } });
    const p = (res.json() as { payload: UiView }).payload;
    expect(p.rows.map((r) => r.values.number)).toEqual(['W-1', 'W-2']);
    const act = async (rowId: string) => (await a.inject({ method: 'POST', url: '/v1/actions', headers: { authorization: `Bearer ${tok}` }, payload: { capability: p.rows.find((r) => r.id === rowId)!.actions[0]!.capability, input: {} } })).json() as { outcome: string };
    // The rule reads the record inside the wrapper: nothing is due on W-2, so it gets no Void button.
    expect(p.rows.find((r) => r.id === 'i2')?.actions).toEqual([]);
    expect((await act('i1')).outcome).toBe('executed');
    expect(executed).toEqual(['i1']);
    // Before acting, Cordon reads the record again through the lookup, also inside its wrapper.
    const again = (await a.inject({ method: 'POST', url: '/v1/render', headers: { authorization: `Bearer ${tok}` }, payload: { widget: 'invoices', params: {} } })).json() as { payload: UiView };
    records[0]!.amountDue = 0;
    const late = await a.inject({ method: 'POST', url: '/v1/actions', headers: { authorization: `Bearer ${tok}` }, payload: { capability: again.payload.rows.find((r) => r.id === 'i1')!.actions[0]!.capability, input: {} } });
    expect((late.json() as { outcome: string }).outcome).toBe('blocked');
    expect(executed).toEqual(['i1']);
  });
});
