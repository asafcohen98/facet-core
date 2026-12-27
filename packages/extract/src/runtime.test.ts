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
  it('send the app its submit event on a press, check the fields first, and never navigate', async () => {
    const { Window } = await import('happy-dom');
    const { keepFormsInPage } = await import('./runtime');
    const win = new Window();
    keepFormsInPage(win as unknown as typeof globalThis);
    const doc = win.document;
    const make = (tag: string, attrs: Record<string, string> = {}, text = '') => {
      const el = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      el.textContent = text;
      return el;
    };
    const f1 = make('form');
    f1.append(make('input', { name: 'q', required: '' }), make('button', {}, 'Find'));
    const f2 = make('form');
    f2.append(make('button', { type: 'button' }, 'Other'));
    doc.body.append(f1, f2);
    const [form, other] = [...win.document.querySelectorAll('form')];
    const got: boolean[] = [];
    form!.addEventListener('submit', (e) => got.push(e.defaultPrevented));
    other!.addEventListener('submit', () => got.push(false));
    const press = (sel: string) => (win.document.querySelector(sel) as unknown as { click(): void }).click();
    press('form button');
    expect(got).toEqual([]);
    (win.document.querySelector('input') as unknown as { value: string }).value = 'Davis';
    press('form button');
    expect(got).toEqual([true]);
    press('button[type="button"]');
    expect(got).toEqual([true]);
    // An app that cancels the press keeps its form unsent.
    win.document.querySelector('form button')!.addEventListener('click', (e) => { e.preventDefault(); });
    press('form button');
    expect(got).toEqual([true]);
    await win.happyDOM.close();
  });
});

describe('keepUrlsWorking', () => {
  it('reads a whole address even when the base is the frame\'s "null" origin, and leaves the rest as it was', async () => {
    const { keepUrlsWorking } = await import('./runtime');
    const g = { URL } as unknown as typeof globalThis;
    keepUrlsWorking(g);
    keepUrlsWorking(g);
    expect(new g.URL('http://localhost:8000/graphql/', 'null').href).toBe('http://localhost:8000/graphql/');
    expect(new g.URL('/graphql/', 'https://shop.example').href).toBe('https://shop.example/graphql/');
    expect(() => new g.URL('/graphql/', 'null')).toThrow();
    expect(new g.URL('https://a.example/x') instanceof URL).toBe(true);
    expect(typeof g.URL.createObjectURL).toBe('function');
  });
});

describe('keepStorageInPage', () => {
  it('gives a page whose storage throws one kept in memory, and leaves working storage alone', async () => {
    const { keepStorageInPage } = await import('./runtime');
    const g = {} as Record<string, unknown>;
    Object.defineProperty(g, 'localStorage', { configurable: true, get: () => { throw new Error('sandboxed'); } });
    const session = { mine: true };
    Object.defineProperty(g, 'sessionStorage', { configurable: true, get: () => session });
    keepStorageInPage(g as unknown as typeof globalThis);
    const ls = g.localStorage as Storage;
    ls.setItem('theme', 'dark');
    expect(ls.getItem('theme')).toBe('dark');
    expect(ls.length).toBe(1);
    expect(ls.key(0)).toBe('theme');
    ls.removeItem('theme');
    expect(ls.getItem('theme')).toBeNull();
    expect(g.sessionStorage).toBe(session);
  });
});

describe('while the widget check records', () => {
  it('notes which fields of each answer the page reads, through fetch and through JSON.parse', async () => {
    const parse = JSON.parse;
    const g = { __CORDON_RECORD__: true } as unknown as typeof globalThis;
    const body = JSON.stringify([{ id: 1, name: 'Leo', pets: [{ name: 'Basil', type: { name: 'cat' } }], secret: 'x' }]);
    try {
      const net = installCordonNetwork({ ...cfg, transport: async () => ({ status: 200, body }) }, g);
      const owners = (await (await g.fetch('/api/owners?lastName=')).json()) as { name: string; pets: { name: string; type: { name: string } }[]; telephone?: string }[];
      expect(owners.map((o) => `${o.name}: ${o.pets.map((p) => `${p.name} (${p.type.name})`).join(', ')} ${o.telephone ?? ''}`)).toEqual(['Leo: Basil (cat) ']);
      // A page that parses the text itself (Angular's HttpClient, axios) is seen too.
      const again = JSON.parse(await (await g.fetch('/api/owners')).text()) as { id: number }[];
      expect(again[0]?.id).toBe(1);
      expect(net.reads['GET /api/owners']).toEqual(['[].name', '[].pets[].name', '[].pets[].type.name', '[].telephone', '[].id']);
      // Plain data stays plain for anything else that parses JSON.
      expect(JSON.parse('{"a":1}')).toEqual({ a: 1 });
    } finally {
      JSON.parse = parse;
    }
  });

  it('records nothing outside the check', async () => {
    const g = {} as unknown as typeof globalThis;
    const net = installCordonNetwork({ ...cfg, transport: async () => ({ status: 200, body: '{"a":1}' }) }, g);
    expect(((await (await g.fetch('/api/x')).json()) as { a: number }).a).toBe(1);
    expect(net.reads).toEqual({});
  });
});
