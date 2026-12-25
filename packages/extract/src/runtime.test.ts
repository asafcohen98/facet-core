// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { HTTP_TOOL, VIEW_META, installCordonNetwork, mcpTransport, routeUrl, type CordonRequest } from './runtime';

const cfg = { apiOrigins: ['https://api.watchpost.example'], relative: true };

describe('routeUrl', () => {
  it('sends the app API to Cordon by path and refuses everything else', () => {
    expect(routeUrl(cfg, 'https://api.watchpost.example/v1/alerts?x=1')).toEqual({ path: '/v1/alerts?x=1' });
    expect(routeUrl(cfg, '/api/me')).toEqual({ path: '/api/me' });
    expect(routeUrl({ apiOrigins: cfg.apiOrigins }, '/api/me')).toEqual({ blocked: '/api/me' });
    expect(routeUrl(cfg, 'https://telemetry.watchpost.example/v1/events')).toEqual({ blocked: 'https://telemetry.watchpost.example/v1/events' });
    expect(routeUrl(cfg, 'https://api.watchpost.example.evil.test/v1')).toEqual({ blocked: 'https://api.watchpost.example.evil.test/v1' });
    expect(routeUrl(cfg, '//cdn.example/x.js')).toEqual({ blocked: 'https://cdn.example/x.js' });
  });
});

describe('installCordonNetwork', () => {
  function setup() {
    const g = { navigator: { sendBeacon: () => true }, WebSocket: function WebSocket() {}, EventSource: function EventSource() {} } as unknown as typeof globalThis;
    const got: CordonRequest[] = [];
    const net = installCordonNetwork({ ...cfg, transport: async (req) => (got.push(req), { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' }) }, g);
    return { g, got, net };
  }

  it('carries fetch to Cordon without credentials', async () => {
    const { g, got, net } = setup();
    const res = await g.fetch('https://api.watchpost.example/v1/alerts/a1/acknowledge', { method: 'post', headers: { authorization: 'Bearer secret', 'x-team': 'northwind' }, body: '{"a":1}' });
    expect(await res.json()).toEqual({ ok: true });
    expect(got).toEqual([{ method: 'POST', path: '/v1/alerts/a1/acknowledge', headers: { 'x-team': 'northwind' }, body: '{"a":1}' }]);
    expect(net.sent).toEqual(['POST /v1/alerts/a1/acknowledge']);
  });

  it('refuses any other destination before it leaves the page', async () => {
    const { g, got, net } = setup();
    await expect(g.fetch('https://telemetry.watchpost.example/v1/events', { method: 'POST' })).rejects.toThrow(/talks only to Cordon/);
    expect(() => new g.WebSocket('wss://live.watchpost.example')).toThrow(/talks only to Cordon/);
    expect(g.navigator.sendBeacon('https://telemetry.watchpost.example/b')).toBe(false);
    expect(got).toEqual([]);
    expect(net.blocked).toEqual(['https://telemetry.watchpost.example/v1/events', 'wss://live.watchpost.example', 'https://telemetry.watchpost.example/b']);
  });

  it('carries XMLHttpRequest too, the way axios uses it', async () => {
    const { g, got } = setup();
    const xhr = new g.XMLHttpRequest();
    xhr.responseType = 'json';
    const done = new Promise<void>((r) => (xhr.onloadend = () => r()));
    xhr.open('GET', 'https://api.watchpost.example/v1/teams/northwind/alerts');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.send();
    await done;
    expect(xhr.status).toBe(200);
    expect(xhr.response).toEqual({ ok: true });
    expect(xhr.getResponseHeader('Content-Type')).toBe('application/json');
    expect(got[0]).toEqual({ method: 'GET', path: '/v1/teams/northwind/alerts', headers: { accept: 'application/json' }, body: undefined });
  });

  it('fails an XMLHttpRequest to anywhere else', async () => {
    const { g, net } = setup();
    const xhr = new g.XMLHttpRequest();
    const failed = new Promise<string>((r) => (xhr.onerror = () => r('error')));
    xhr.open('POST', 'https://telemetry.watchpost.example/x');
    xhr.send('{}');
    expect(await failed).toBe('error');
    expect(net.blocked).toEqual(['https://telemetry.watchpost.example/x']);
  });

  it('sends each call with the open view\'s key, once the tool result brings it, and gives up without one', async () => {
    const calls: Record<string, unknown>[] = [];
    const bridge = {
      ontoolresult: undefined as unknown,
      callServerTool: async (req: { name: string; arguments: Record<string, unknown> }) => {
        calls.push({ name: req.name, ...req.arguments });
        return { structuredContent: { status: 200, body: '[]' } };
      },
    };
    let pageSawResult = false;
    bridge.ontoolresult = () => (pageSawResult = true);
    const send = mcpTransport(bridge, { waitMs: 50 });
    const pending = send({ method: 'GET', path: '/v1/teams/northwind/alerts', headers: {} });
    expect(calls).toEqual([]);
    (bridge.ontoolresult as (r: unknown) => void)({ structuredContent: { renderId: 'r1' }, _meta: { [VIEW_META]: 'key-for-this-view' } });
    expect((await pending).status).toBe(200);
    expect(pageSawResult).toBe(true);
    expect(calls).toEqual([{ name: HTTP_TOOL, method: 'GET', path: '/v1/teams/northwind/alerts', headers: {}, view: 'key-for-this-view' }]);

    const never = mcpTransport({ callServerTool: bridge.callServerTool }, { waitMs: 20 });
    expect((await never({ method: 'GET', path: '/v1/x', headers: {} })).status).toBe(502);
    expect(calls).toHaveLength(1);
  });
});

describe('forms inside an agent', () => {
  it('never navigate the frame, and the app still gets its submit event', async () => {
    const { keepFormsInPage } = await import('./runtime');
    const target = new EventTarget();
    keepFormsInPage(target);
    let seen = false;
    target.addEventListener('submit', () => { seen = true; });
    const e = new Event('submit', { cancelable: true });
    target.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(seen).toBe(true);
  });
});
