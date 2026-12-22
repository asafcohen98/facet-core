// A lifted widget's own API calls, answered by Cordon through the gates: Watchpost's alerts table (see
// apps/watchpost and @facet/extract) calls GET /v1/teams/{teamId}/alerts and POST /v1/alerts/{id}/acknowledge;
// through facet_http it gets the list in its API's own shape with only the fields this person may see, and
// its acknowledge runs through the Action Gate. A call the manifest does not map gets 404.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockFlags, DEMO_FLAGS, opsFromOpenApi } from '@facet/adapters';
import { loadManifest } from '@facet/manifest';
import { buildProxy, createDemoStack } from '@facet/proxy';
import { describe, expect, it } from 'vitest';
import { HTTP_TOOL, httpTargets, wrapAt } from './http-bridge';
import { PayloadCache, VIEW_META, httpProxyClient } from './mcp';
import { buildServer } from './server';
import { connectTestClient, injectFetch } from './testing';

const wp = (p: string) => readFileSync(fileURLToPath(new URL(`../../../apps/watchpost/${p}`, import.meta.url)), 'utf8');
const openapiText = wp('openapi.yaml');
// The drafted manifest, with the permissions renamed to ones the demo's people hold (the step the generator
// leaves to the company).
const manifestText = wp('cordon/manifest.yaml').replace('alerts:read', 'invoices:read').replace('alerts:acknowledge_alert', 'refunds:create');
const manifest = loadManifest(manifestText);
const targets = httpTargets(opsFromOpenApi(openapiText), manifest);

const alerts = [
  { id: 'a1', title: 'Disk almost full', severity: 'high', status: 'open', internal_note: 'Customer is on a legacy plan' },
  { id: 'a2', title: 'Slow checkout', severity: 'low', status: 'open', internal_note: 'Escalated by sales' },
];
const backend = {
  read: async (op: string, params: Readonly<Record<string, string>>) => {
    if (op === 'listTeamAlerts') return params.teamId === 'northwind' ? { data: alerts } : { data: [] };
    return alerts.find((a) => a.id === params.id);
  },
  execute: async (_op: string, input: Readonly<Record<string, unknown>>) => {
    const a = alerts.find((x) => x.id === input.id);
    if (a !== undefined) a.status = 'acknowledged';
    return { ok: true, status: 204, body: undefined };
  },
};
const { engine, demo } = await createDemoStack({ manifestText, openapiText, backend, flags: { adapter: createMockFlags(DEMO_FLAGS), write: async () => undefined } });
const proxy = await buildProxy({ engine, demo });
const mcp = buildServer({}, { deps: { manifest, proxy: httpProxyClient('http://proxy.test', injectFetch(proxy)), cache: new PayloadCache(), appHtml: () => '', http: targets }, allowedOrigins: [] });
/** Opens the Alerts widget as the assistant would, and returns the key its page gets (in _meta). */
const openAlerts = async (client: Awaited<ReturnType<typeof connectTestClient>>) => (await client.callTool({ name: 'alerts', arguments: { teamId: 'northwind' } }))._meta?.[VIEW_META] as string;
const tokenFor = async (userId: string) => ((await proxy.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;

describe('httpTargets', () => {
  it('maps each call to the widget or action that uses its operation', () => {
    expect(targets('GET', '/v1/teams/northwind/alerts')).toEqual({ kind: 'list', widget: 'alerts', params: { teamId: 'northwind' } });
    expect(targets('GET', '/v1/alerts/a1')).toEqual({ kind: 'record', widget: 'alerts', recordId: 'a1' });
    expect(targets('POST', '/v1/alerts/a%201/acknowledge')).toEqual({ kind: 'action', widget: 'alerts', action: 'acknowledge_alert', recordId: 'a 1' });
    expect(targets('GET', '/v1/teams/northwind/alerts.csv')).toBeUndefined();
    expect(targets('DELETE', '/v1/alerts/a1')).toBeUndefined();
  });

  it('wraps an answer the way the API does', () => {
    expect(wrapAt('data', [1])).toEqual({ data: [1] });
    expect(wrapAt('a.b', 1)).toEqual({ a: { b: 1 } });
    expect(wrapAt(undefined, 1)).toBe(1);
  });
});

describe('a lifted widget calling its own API through Cordon', () => {
  it('gets the list in its own shape with only what this person may see, and acknowledges through the Action Gate', async () => {
    const client = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const view = await openAlerts(client);
    const call = async (method: string, path: string, body?: string) => {
      const res = await client.callTool({ name: HTTP_TOOL, arguments: { method, path, view, ...(body === undefined ? {} : { body }) } });
      const sc = res.structuredContent as { status: number; body?: string };
      return { status: sc.status, json: sc.body === undefined ? undefined : (JSON.parse(sc.body) as unknown) };
    };

    const list = await call('GET', '/v1/teams/northwind/alerts');
    expect(list.status).toBe(200);
    // The API's own shape ({ data: [...] }), the id under the manifest's id field, and no internal_note:
    // the manifest shows it to admins only, and Sam is support.
    expect(list.json).toEqual({ data: [
      { id: 'a1', title: 'Disk almost full', severity: 'high', status: 'open' },
      { id: 'a2', title: 'Slow checkout', severity: 'low', status: 'open' },
    ] });

    expect((await call('GET', '/v1/alerts/a2')).json).toEqual({ id: 'a2', title: 'Slow checkout', severity: 'low', status: 'open' });
    expect(await call('POST', '/v1/alerts/a1/acknowledge')).toMatchObject({ status: expect.any(Number) });
    expect(alerts[0]?.status).toBe('acknowledged');

    // A second press on another record works too; the first capability was single-use.
    expect([200, 204]).toContain((await call('POST', '/v1/alerts/a2/acknowledge')).status);
    expect(alerts[1]?.status).toBe('acknowledged');

    // The CSV export is not in the manifest, so the agent gets nothing.
    expect((await call('GET', '/v1/teams/northwind/alerts.csv')).status).toBe(404);
    // Nor is a record Cordon never showed this person.
    expect((await call('GET', '/v1/alerts/zz')).status).toBe(404);
  });

  it('sends an action to a person for approval unless the manifest says the lifted widget may run it', async () => {
    const strict = manifestText.replace(/\n\s*lifted: allow/, '');
    expect(strict).not.toContain('lifted:');
    const s = await createDemoStack({ manifestText: strict, openapiText, backend, flags: { adapter: createMockFlags(DEMO_FLAGS), write: async () => undefined } });
    const p = await buildProxy({ engine: s.engine, demo: s.demo });
    const m = loadManifest(strict);
    const server = buildServer({}, { deps: { manifest: m, proxy: httpProxyClient('http://proxy.test', injectFetch(p)), cache: new PayloadCache(), appHtml: () => '', http: httpTargets(opsFromOpenApi(openapiText), m) }, allowedOrigins: [] });
    const tok = ((await p.inject({ method: 'POST', url: '/demo/token', payload: { userId: 'sam@northwind' } })).json() as { token: string }).token;
    const client = await connectTestClient(server, tok);
    const view = await openAlerts(client);
    const call = async (method: string, path: string) => (await client.callTool({ name: HTTP_TOOL, arguments: { method, path, view } })).structuredContent as { status: number; body?: string };
    alerts[0]!.status = 'open';
    await call('GET', '/v1/teams/northwind/alerts');
    const res = await call('POST', '/v1/alerts/a1/acknowledge');
    // Cordon cannot tell Sam's click from a call the agent's model made, so it waits for a person.
    expect(res.status).toBe(202);
    expect(JSON.parse(res.body ?? '{}')).toMatchObject({ status: 'pending_approval' });
    expect(alerts[0]?.status).toBe('open');
  });

  it('refuses a person the widget is not for', async () => {
    const client = await connectTestClient(mcp, await tokenFor('vera@northwind'));
    const view = await openAlerts(client);
    const res = await client.callTool({ name: HTTP_TOOL, arguments: { method: 'POST', path: '/v1/alerts/a1/acknowledge', view } });
    expect((res.structuredContent as { status: number }).status).toBe(403);
  });

  it('answers only the widget\'s own page: a call without the open view\'s key gets nothing', async () => {
    const sam = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const view = await openAlerts(sam);
    alerts[1]!.status = 'open';
    for (const args of [{}, { view: 'a-key-the-model-made-up-itself' }]) {
      const list = await sam.callTool({ name: HTTP_TOOL, arguments: { method: 'GET', path: '/v1/teams/northwind/alerts', ...args } });
      expect(list.isError).toBe(true);
      expect(JSON.stringify(list)).not.toContain('Slow checkout');
      const act = await sam.callTool({ name: HTTP_TOOL, arguments: { method: 'POST', path: '/v1/alerts/a2/acknowledge', ...args } });
      expect(act.isError).toBe(true);
    }
    expect(alerts[1]?.status).toBe('open');
    // Another person cannot use Sam's key either.
    const vera = await connectTestClient(mcp, await tokenFor('vera@northwind'));
    expect((await vera.callTool({ name: HTTP_TOOL, arguments: { method: 'GET', path: '/v1/teams/northwind/alerts', view } })).isError).toBe(true);
  });
});
