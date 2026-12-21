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
