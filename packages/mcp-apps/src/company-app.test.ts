// A company's own component inside the agent, end to end: the host reads the company's page for the widget,
// the assistant calls the widget tool, and the company's view (built on @facet/embed) gets its rows and runs
// its action through the host bridge, under the same gates as Cordon's generic app.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import { createCordonView, createMcpAppClient } from '@facet/embed';
import { loadManifest } from '@facet/manifest';
import { buildProxy, createDemoStack } from '@facet/proxy';
import { describe, expect, it, vi } from 'vitest';
import { companyAppHtml, parseCompanyApps } from './company-apps';
import { PayloadCache, httpProxyClient } from './mcp';
import { buildServer } from './server';
import { connectTestClient, injectFetch } from './testing';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const mem = createMockFlags(DEMO_FLAGS);
const { engine, demo } = await createDemoStack({ manifestText, backend: createMockBilling(), flags: { adapter: mem, write: async (st) => { for (const [t, f] of Object.entries(st)) for (const [k, v] of Object.entries(f)) mem.set(t, k, v); } } });
const proxy = await buildProxy({ engine, demo });
const manifest = loadManifest(manifestText);
const companyPage = '<html><body>Acme Billing invoices</body></html>';
const fetchPage = vi.fn(async () => new Response(companyPage, { headers: { 'content-type': 'text/html' } }));
const mcp = buildServer({}, {
  deps: {
    manifest, proxy: httpProxyClient('http://proxy.test', injectFetch(proxy)), cache: new PayloadCache(),
    appHtml: companyAppHtml(parseCompanyApps('invoices=https://acme.example/cordon/invoices.html', Object.keys(manifest.widgets)), (w) => `generic:${w}`, { fetch: fetchPage as unknown as typeof fetch }),
  },
  allowedOrigins: [],
});
const tokenFor = async (userId: string) => ((await proxy.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;

describe('a company\'s own component in the agent', () => {
  it('serves the company page for its widget and Cordon\'s for the others', async () => {
    const client = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const read = async (uri: string) => (await client.readResource({ uri })).contents[0] as { text: string };
    expect((await read('ui://facet/invoices')).text).toBe(companyPage);
    expect((await read('ui://facet/credits')).text).toBe('generic:credits');
  });

  it('gets the rows Cordon allows and runs a refund through the gates', async () => {
    const client = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const cordon = createMcpAppClient({ callServerTool: (req) => client.callTool(req) as never }, { watchMs: 60_000 });
    const view = createCordonView(cordon, 'invoices', {}, { live: false });
    const stop = view.subscribe(() => undefined);
    const shown = await client.callTool({ name: 'invoices', arguments: { customer: 'LUMEN-114' } });
    cordon.receive(shown.structuredContent, shown._meta);
    await vi.waitFor(() => expect(view.get().status).toBe('ready'));
    const s = view.get();
    if (s.status !== 'ready') throw new Error('not ready');
    expect(view.has('card_last4')).toBe(false);
    const nw1002 = s.rows.find((r) => r.values.number === 'NW-1002')!;
    expect(nw1002.values.refundable).toBe(120);
    expect(await view.act(nw1002.id, 'refund', { amount: 5000 })).toMatchObject({ outcome: 'blocked' });
    expect(await view.act(nw1002.id, 'refund', { amount: 20 })).toMatchObject({ outcome: 'executed' });
    const after = view.get();
    expect(after.status === 'ready' && after.rows.find((r) => r.id === nw1002.id)?.values.refundable).toBe(100);
    stop();
  });
});
