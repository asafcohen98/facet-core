// MCP Apps adapter seam: an MCP client (the host) talking to the adapter, which talks to the proxy.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getToolUiResourceUri, isToolVisibilityAppOnly } from '@modelcontextprotocol/ext-apps/app-bridge';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import type { ActionOutcome, UiView } from '@facet/contract';
import { loadManifest } from '@facet/manifest';
import { buildProxy, createDemoStack } from '@facet/proxy';
import { describe, expect, it } from 'vitest';
import { ACT_TOOL, PART_TOOL, PAYLOAD_TOOL, PayloadCache, REFRESH_TOOL, VERSION_TOOL, VIEW_META, VIEW_TTL_MS, httpProxyClient, ownerOf } from './mcp';

/** The open view's key: in the tool result's _meta, for the widget's page and not the model. */
const viewOf = (r: { _meta?: Record<string, unknown> | undefined }) => r._meta?.[VIEW_META] as string;
import { buildServer } from './server';
import { connectTestClient, injectFetch } from './testing';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const mem = createMockFlags(DEMO_FLAGS);
const { engine, demo } = await createDemoStack({ manifestText, backend: createMockBilling(), flags: { adapter: mem, write: async (st) => { for (const [t, f] of Object.entries(st)) for (const [k, v] of Object.entries(f)) mem.set(t, k, v); } } });
const proxy = await buildProxy({ engine, demo });
const mcp = buildServer({}, {
  deps: { manifest: loadManifest(manifestText), proxy: httpProxyClient('http://proxy.test', injectFetch(proxy)), cache: new PayloadCache(), appHtml: (w) => `<html><body>${w}</body></html>` },
  allowedOrigins: [],
});
const tokenFor = async (userId: string) => ((await proxy.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;

describe('MCP Apps adapter', () => {
  it('offers one app tool per widget to the model, and keeps the payload and action tools app-only', async () => {
    const client = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const tools = (await client.listTools()).tools;
    expect(tools.filter((t) => !isToolVisibilityAppOnly(t)).map((t) => t.name).sort()).toEqual(['credits', 'invoices']);
    expect(tools.filter((t) => isToolVisibilityAppOnly(t)).map((t) => t.name).sort()).toEqual([ACT_TOOL, PAYLOAD_TOOL, REFRESH_TOOL, VERSION_TOOL].sort());
    expect(getToolUiResourceUri(tools.find((t) => t.name === 'invoices')!)).toBe('ui://facet/invoices');
  });

  it('gives the model only toModel fields, the app the full redacted payload, and runs actions through the Action Gate', async () => {
    const client = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const r = await client.callTool({ name: 'invoices', arguments: { customer: 'LUMEN-114' } });
    const modelText = JSON.stringify(r.content);
    expect(modelText).toContain('NW-1001');
    expect(modelText).not.toContain('dana@');
    expect(modelText).not.toContain('eyJ');
    const renderId = (r.structuredContent as { renderId: string }).renderId;
    const view = viewOf(r);
    expect(view).toMatch(/^[\w-]+\.[0-9a-z]+\.[\w-]{43}$/);
    expect(modelText + JSON.stringify(r.structuredContent)).not.toContain(view);
    const p = await client.callTool({ name: PAYLOAD_TOOL, arguments: { renderId, view } });
    const payload = (p.structuredContent as { payload: UiView }).payload;
    expect(payload.rows[0]!.values.contact_email).toBe('dana@lumen.example');
    const cap = payload.rows.find((x) => x.values.number === 'NW-1001')!.actions[0]!.capability;
    const a = await client.callTool({ name: ACT_TOOL, arguments: { capability: cap, input: { amount: 740 }, view } });
    expect((a.structuredContent as { outcome: ActionOutcome }).outcome).toMatchObject({ outcome: 'pending_approval' });
    const audit = (await proxy.inject({ method: 'GET', url: '/demo/audit?tenant=northwind' })).json() as { entries: { surface: string; kind: string }[] };
    expect(audit.entries.filter((e) => e.surface === 'mcp').map((e) => e.kind)).toEqual(['render', 'action']);
  });

  it('does not hand one person\'s payload to another', async () => {
    const sam = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const r = await sam.callTool({ name: 'invoices', arguments: {} });
    const vera = await connectTestClient(mcp, await tokenFor('vera@northwind'));
    const own = viewOf(await vera.callTool({ name: 'invoices', arguments: {} }));
    const renderId = (r.structuredContent as { renderId: string }).renderId;
    expect((await vera.callTool({ name: PAYLOAD_TOOL, arguments: { renderId, view: own } })).isError).toBe(true);
    expect((await vera.callTool({ name: PAYLOAD_TOOL, arguments: { renderId, view: viewOf(r) } })).isError).toBe(true);
  });

  it('refuses every widget-only call without the open view\'s key, as a model calling them directly would make it', async () => {
    const sam = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const r = await sam.callTool({ name: 'invoices', arguments: { customer: 'LUMEN-114' } });
    const renderId = (r.structuredContent as { renderId: string }).renderId;
    const leaked = (x: unknown) => JSON.stringify(x).includes('dana@');
    for (const args of [{ renderId }, { renderId, view: 'not-the-key-for-this-open-view' }]) {
      const p = await sam.callTool({ name: PAYLOAD_TOOL, arguments: args });
      expect(p.isError).toBe(true);
      expect(leaked(p)).toBe(false);
      const again = await sam.callTool({ name: REFRESH_TOOL, arguments: args });
      expect(again.isError).toBe(true);
      expect(leaked(again)).toBe(false);
    }
    expect((await sam.callTool({ name: VERSION_TOOL, arguments: {} })).isError).toBe(true);
    expect((await sam.callTool({ name: ACT_TOOL, arguments: { capability: 'x', input: {} } })).isError).toBe(true);
    // The widget's own page, with the key, still gets everything.
    expect(leaked(await sam.callTool({ name: PAYLOAD_TOOL, arguments: { renderId, view: viewOf(r) } }))).toBe(true);
  });

  it('signs open views\' keys, so another instance with the same secret accepts them, and nobody else does', () => {
    let now = 0;
    const a = new PayloadCache(() => now, 'shared-secret');
    const b = new PayloadCache(() => now, 'shared-secret');
    const key = a.openView('sam', 'invoices');
    expect(b.view('sam', key)).toBe('invoices');
    expect(b.view('vera', key)).toBeUndefined();
    expect(new PayloadCache(() => now, 'another-secret').view('sam', key)).toBeUndefined();
    // The widget is part of what is signed: renaming it breaks the key.
    const [, exp, sig] = key.split('.');
    expect(b.view('sam', `${Buffer.from('credits').toString('base64url')}.${exp ?? ''}.${sig ?? ''}`)).toBeUndefined();
    now += VIEW_TTL_MS + 1;
    expect(b.view('sam', key)).toBeUndefined();
  });

  it('knows a person by who the token names, so a refreshed token keeps their open views', () => {
    const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
    expect(ownerOf(jwt({ iss: 'idp', sub: 'sam@northwind', iat: 1 }))).toBe(ownerOf(jwt({ iss: 'idp', sub: 'sam@northwind', iat: 2 })));
    expect(ownerOf(jwt({ iss: 'idp', sub: 'sam@northwind' }))).not.toBe(ownerOf(jwt({ iss: 'other', sub: 'sam@northwind' })));
    expect(ownerOf('opaque-token')).toMatch(/^token:/);
  });
});

describe('live changes in an open widget', () => {
  it('sees the change counter move when a flag flips, and renders again without the Refund action', async () => {
    const sam = await connectTestClient(mcp, await tokenFor('sam@northwind'));
    const r = await sam.callTool({ name: 'invoices', arguments: { customer: 'LUMEN-114' } });
    const renderId = (r.structuredContent as { renderId: string }).renderId;
    const view = viewOf(r);
    const v0 = ((await sam.callTool({ name: VERSION_TOOL, arguments: { view } })).structuredContent as { version: number }).version;

    await proxy.inject({ method: 'POST', url: '/demo/flags', payload: { tenant: 'northwind', flag: 'refunds_v2', value: false } });
    const v1 = ((await sam.callTool({ name: VERSION_TOOL, arguments: { view } })).structuredContent as { version: number }).version;
    expect(v1).toBeGreaterThan(v0);

    const again = await sam.callTool({ name: REFRESH_TOOL, arguments: { renderId, view } });
    const payload = (again.structuredContent as { payload: UiView }).payload;
    expect(payload.rows.every((x) => x.actions.length === 0)).toBe(true);
    await proxy.inject({ method: 'POST', url: '/demo/flags', payload: { tenant: 'northwind', flag: 'refunds_v2', value: true } });

    const vera = await connectTestClient(mcp, await tokenFor('vera@northwind'));
    const veraView = viewOf(await vera.callTool({ name: 'invoices', arguments: {} }));
    expect((await vera.callTool({ name: REFRESH_TOOL, arguments: { renderId, view: veraView } })).isError).toBe(true);
  });
});

describe('a company page in parts', () => {
  const parts: Record<string, Record<string, string>> = { invoices: { 'widget.js': '__cordon.define("widget.js",function(){});' } };
  const withParts = buildServer({}, {
    deps: { manifest: loadManifest(manifestText), proxy: httpProxyClient('http://proxy.test', injectFetch(proxy)), cache: new PayloadCache(), appHtml: (w) => `<html><body>${w}</body></html>`, appPart: async (w, f) => parts[w]?.[f] },
    allowedOrigins: [],
  });

  it("hands the open widget's page its own parts, app-only, and nothing without the open view's key", async () => {
    const sam = await connectTestClient(withParts, await tokenFor('sam@northwind'));
    const tools = (await sam.listTools()).tools;
    expect(isToolVisibilityAppOnly(tools.find((t) => t.name === PART_TOOL)!)).toBe(true);
    const view = viewOf(await sam.callTool({ name: 'invoices', arguments: {} }));
    const got = await sam.callTool({ name: PART_TOOL, arguments: { file: 'widget.js', view } });
    expect((got.structuredContent as { part: string }).part).toContain('__cordon.define');
    expect((await sam.callTool({ name: PART_TOOL, arguments: { file: 'p-none.js', view } })).isError).toBe(true);
    expect((await sam.callTool({ name: PART_TOOL, arguments: { file: 'widget.js', view: 'x'.repeat(40) } })).isError).toBe(true);
    // Another widget's page is not this view's to read.
    const credits = viewOf(await sam.callTool({ name: 'credits', arguments: {} }));
    expect((await sam.callTool({ name: PART_TOOL, arguments: { file: 'widget.js', view: credits } })).isError).toBe(true);
    expect((await sam.callTool({ name: PART_TOOL, arguments: { file: '../secrets', view } })).isError).toBe(true);
  });
});
