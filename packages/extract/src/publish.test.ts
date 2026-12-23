// The extract command's --publish: the report reaches Cordon's widget checks, through the proxy's own
// route, under the sender's token.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import { buildProxy, createDemoStack } from '@facet/proxy';
import { describe, expect, it } from 'vitest';
import { judge } from './inspect';
import { publishReport } from './publish';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const stack = await createDemoStack({ manifestText, backend: createMockBilling(), flags: { adapter: createMockFlags(DEMO_FLAGS), write: async () => undefined } });
const app = await buildProxy({ ...stack, rateLimit: false });
// fetch, answered by the proxy in process.
const local: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const res = await app.inject({ method: (init?.method ?? 'GET') as 'POST', url: url.pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
  return new Response(res.body, { status: res.statusCode, headers: { 'content-type': 'application/json' } });
};
const report = judge({
  widget: 'Watchpost alerts', bytes: 210_000, router: 'react-router', rendered: { text: 400, errors: [] },
  calls: [{ call: 'GET /v1/teams/northwind/alerts.csv', usedBy: [], answer: 'unmapped', status: 404 }],
  buttons: [{ label: 'Export CSV', calls: ['GET /v1/teams/northwind/alerts.csv'], errors: [], blocked: [] }],
  blocked: [], escaped: [], hostUse: [],
}, []);

describe('publishReport', () => {
  it('sends the report to Cordon, where it shows per widget', async () => {
    const token = stack.demo.tokenFor('ada@acme');
    const sent = await publishReport({ cordon: 'http://127.0.0.1:4000', token: await token, report, source: 'CI main@f07abf1', fetch: local });
    expect(sent).toMatchObject({ ok: true, passed: false });
    const r = await stack.widgetChecks.list(await stack.demo.tokenFor('lin@acme'));
    expect(r.ok && r.value.widgets.map((w) => [w.widget, w.latest.source])).toEqual([['Watchpost alerts', 'CI main@f07abf1']]);
  });

  it('says why when Cordon refuses it, and will not send it over plain http to another host', async () => {
    expect(await publishReport({ cordon: 'http://127.0.0.1:4000', token: await stack.demo.tokenFor('fiona@northwind'), report, fetch: local })).toMatchObject({ ok: false, status: 403 });
    expect(await publishReport({ cordon: 'http://cordon.example.com', token: 't', report, fetch: local })).toMatchObject({ ok: false, error: 'Send the report over https (got http://cordon.example.com).' });
  });
});
