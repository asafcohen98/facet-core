// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Resource } from '@facet/spec-parser';
import type { ComponentMapping } from '../bind';
import { mount, scopeCss, sessionFromEndpoint, type ElementEvent, type ElementHandle, type FetchFn, type VendorBundle } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const field = (path: string, kind = 'text') => ({ path, label: path, kind, type: 'string', nullable: false, required: true, sensitive: false }) as const;
const isolate = {
  operationId: 'isolateHost', method: 'post', path: '/hosts/{id}/isolate', params: [{ name: 'id', in: 'path', required: true, field: field('id', 'id') }],
  tags: [], deprecated: false, verb: 'isolate', label: 'Isolate host', scope: 'item', destructive: true, policy: 'approval', policyReason: '',
  body: [{ ...field('reason'), required: false, label: 'Reason' }], bodyRequired: false,
};
const resource = {
  id: 'hosts', label: 'Hosts', singular: 'Host', kind: 'collection', path: '/hosts', scopeParams: [],
  list: { operationId: 'listHosts', method: 'get', path: '/hosts', params: [{ name: 'status', in: 'query', required: false, field: field('status', 'badge') }, { name: 'limit', in: 'query', required: false, field: field('limit') }], tags: [], deprecated: false, itemsPath: ['data'], pagination: { style: 'cursor', cursorParam: 'cursor', limitParam: 'limit' } },
  fields: [field('id', 'id'), field('hostname'), field('status', 'badge')], listFields: [field('id', 'id'), field('hostname'), field('status', 'badge')],
  idField: 'id', actions: [isolate],
} as unknown as Resource;
const mapping: ComponentMapping = {
  resource: 'hosts', component: 'Table', mode: 'list', dataProp: 'rows',
  bindings: [
    { target: 'rows[].id', source: 'id', confidence: 1, stage: 'heuristic', reasons: [] },
    { target: 'rows[].name', source: 'hostname', confidence: 1, stage: 'heuristic', reasons: [] },
  ],
  events: [{ event: 'onContain', action: 'isolateHost', args: [{ param: 'id', source: 'id' }], confidence: 0.9, stage: 'heuristic', reasons: [] }],
  unbound: { targets: [], events: [] }, review: [],
};
const HOSTILE = '<img src=x onerror="alert(1)">';

function Table({ rows, onContain }: { rows: { id: string; name: string }[]; onContain?: (id: string) => void }) {
  return (
    <ul>
      {rows.map((r) => (
        <li key={r.id} data-id={r.id}>
          {r.name}
          <button type="button" onClick={() => onContain?.(r.id)}>Contain</button>
        </li>
      ))}
    </ul>
  );
}
const bundle: VendorBundle = { library: 'test-ui', releases: { '1.0.0': { components: { Table }, css: '.x{color:red}' } } };

interface Fake { fetch: FetchFn; calls: { url: string; init?: RequestInit }[] }
function fakeGateway(opts: { deny?: boolean; actionStatus?: number } = {}): Fake {
  const calls: Fake['calls'] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const f: FetchFn = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const u = new URL(url, 'http://page.test');
    if (u.pathname === '/api/session') return json(200, { token: 'tok', expiresAt: new Date(Date.now() + 600_000).toISOString(), gateway: 'http://gw.test' });
    if (u.pathname === '/v1/elements/halvard.hosts') {
      return opts.deny
        ? json(200, { element: 'halvard.hosts', decision: 'deny', rule: 'r', reason: 'Hosts are part of the Enterprise plan.' })
        : json(200, { element: 'halvard.hosts', decision: 'allow', rule: 'r', fields: { id: 'clear', hostname: 'clear', status: 'clear' }, export: { allowed: false }, copy: { allowed: true }, upstream: 'halvard', resource,
          explain: { actions: [{ operationId: 'isolateHost', label: 'Isolate host', purpose: 'Cut a host off the network.', preconditions: [], sideEffects: ['All traffic stops.'], reversibility: { reversible: 'yes', note: 'Release host undoes it.' }, blastRadius: 'One host.' }] } });
    }
    if (u.pathname === '/v1/elements/halvard.hosts/mapping') return json(200, { element: 'halvard.hosts', version: '1.0.0', current: true, library: { name: 'test-ui', version: '1.0.0' }, mappings: [mapping] });
    if (u.pathname === '/v1/upstreams/halvard/hosts') return json(200, { data: [{ id: 'h1', hostname: 'acme-ws-1', status: 'online' }, { id: 'h2', hostname: HOSTILE, status: 'online' }], next_cursor: null });
    if (u.pathname === '/v1/actions') {
      return (opts.actionStatus ?? 202) === 202
        ? json(202, { decision: 'approval', reason: 'A SOC lead approves isolations.', approval: { id: 'ap1' } })
        : json(200, { decision: 'allow', result: { ok: true, status: 200 } });
    }
    return json(404, { error: 'not_found' });
  };
  return { fetch: f, calls };
}

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 100 && !fn(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  expect(fn()).toBe(true);
};

let handle: ElementHandle | undefined;
afterEach(() => {
  act(() => handle?.destroy());
  handle = undefined;
  document.body.replaceChildren();
});

function setup(gw: Fake, extra: { pin?: string; onEvent?: (e: ElementEvent) => void; filters?: Record<string, string> } = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    handle = mount(host, { element: 'halvard.hosts', session: { url: '/api/session', body: { as: 'analyst' } }, bundle, fetch: gw.fetch, ...extra });
  });
  const root = host.shadowRoot;
  if (!root) throw new Error('no shadow root');
  return { host, root };
}

describe('element core: mount()', () => {
  it('renders the vendor component inside a shadow root, bound by the published mapping', async () => {
    const gw = fakeGateway();
    const events: ElementEvent[] = [];
    const { host, root } = setup(gw, { onEvent: (e) => events.push(e) });
    await until(() => root.querySelectorAll('li').length === 2);
    expect(root.querySelector('li')?.textContent).toContain('acme-ws-1');
    expect(host.children).toHaveLength(0); // nothing in the light DOM: the page's CSS cannot reach in, ours cannot leak out
    expect([...root.querySelectorAll('style')].map((s) => s.textContent).join('')).toContain('.x{color:red}');
    expect(events).toContainEqual({ type: 'ready', element: 'halvard.hosts', version: '1.0.0', renderer: 'vendor' });
    // The session came from the customer's own endpoint; the gateway saw only the element token.
    expect(gw.calls[0]?.url).toBe('/api/session');
    expect(JSON.parse(String(gw.calls[0]?.init?.body))).toEqual({ as: 'analyst' });
    const gwCall = gw.calls.find((c) => c.url.startsWith('http://gw.test/v1/upstreams'));
    expect(new Headers(gwCall?.init?.headers).get('authorization')).toBe('Bearer tok');
  });

  it('renders API text as text, never as HTML', async () => {
    const { root } = setup(fakeGateway());
    await until(() => root.querySelectorAll('li').length === 2);
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('li[data-id="h2"]')?.textContent).toContain(HOSTILE);
  });

  it('shows "not available" and nothing else when the policy denies the element', async () => {
    const gw = fakeGateway({ deny: true });
    const { root } = setup(gw);
    await until(() => root.querySelector('[data-facet-state="not-available"]') !== null);
    expect(root.textContent).toContain('Hosts are part of the Enterprise plan.');
    expect(gw.calls.some((c) => c.url.includes('/v1/upstreams'))).toBe(false); // no data is even requested
  });

  it('routes a component event to the gateway action, after a confirmation labelled from the spec', async () => {
    const gw = fakeGateway();
    const events: ElementEvent[] = [];
    const { root } = setup(gw, { onEvent: (e) => events.push(e) });
    await until(() => root.querySelectorAll('li').length === 2);
    act(() => root.querySelector<HTMLButtonElement>('li[data-id="h1"] button')?.click());
    const dialog = root.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Isolate host: acme-ws-1');
    expect(dialog?.textContent).toContain('All traffic stops.');
    const textarea = dialog?.querySelector('textarea');
    if (!textarea) throw new Error('no reason field');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, 'beaconing');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Isolate host');
    act(() => confirm?.click());
    await until(() => root.querySelector('[data-facet-notice]') !== null);
    expect(root.querySelector('[data-facet-notice]')?.textContent).toContain('sent for approval');
    const call = gw.calls.find((c) => c.url === 'http://gw.test/v1/actions');
    expect(JSON.parse(String(call?.init?.body))).toEqual({ upstream: 'halvard', operationId: 'isolateHost', params: { id: 'h1' }, body: { reason: 'beaconing' } });
    expect(events).toContainEqual({ type: 'action', element: 'halvard.hosts', operationId: 'isolateHost', outcome: 'pending-approval' });
  });

  it('sends the pinned element version on every gateway call', async () => {
    const gw = fakeGateway();
    const { root } = setup(gw, { pin: '1.0.0' });
    await until(() => root.querySelectorAll('li').length === 2);
    const gwCalls = gw.calls.filter((c) => c.url.startsWith('http://gw.test'));
    expect(gwCalls.length).toBeGreaterThan(2);
    for (const c of gwCalls) expect(new Headers(c.init?.headers).get('facet-element-version')).toBe('1.0.0');
  });

  it('sends only the list filters the spec declares, and never lets a caller set paging', async () => {
    const gw = fakeGateway();
    const { root } = setup(gw, { filters: { status: 'online', limit: '5000', 'x-evil': '1' } });
    await until(() => root.querySelectorAll('li').length === 2);
    const list = gw.calls.map((c) => new URL(c.url, 'http://page.test')).find((u) => u.pathname === '/v1/upstreams/halvard/hosts')!;
    expect([...list.searchParams.entries()]).toEqual([['status', 'online'], ['limit', '100']]);
  });

  it('says so when the bundle lacks the library release the mapping names', async () => {
    const gw = fakeGateway();
    const host = document.createElement('div');
    document.body.appendChild(host);
    act(() => {
      handle = mount(host, { element: 'halvard.hosts', session: { url: '/api/session' }, bundle: { library: 'test-ui', releases: {} }, fetch: gw.fetch });
    });
    await until(() => host.shadowRoot?.querySelector('[role="alert"]') !== null && host.shadowRoot?.querySelector('[role="alert"]') !== undefined);
    expect(host.shadowRoot?.textContent).toContain('does not include');
  });
});

describe('sessions', () => {
  it('asks the customer endpoint once and renews before expiry', async () => {
    let now = Date.parse('2026-12-20T10:00:00Z');
    let n = 0;
    const f: FetchFn = async () => {
      n += 1;
      return new Response(JSON.stringify({ token: `t${String(n)}`, expiresAt: new Date(now + 300_000).toISOString(), gateway: 'http://gw' }), { status: 200 });
    };
    const s = sessionFromEndpoint('/api/session', {}, f, () => now);
    expect((await Promise.all([s(), s()])).map((x) => x.token)).toEqual(['t1', 't1']);
    now += 250_000;
    expect((await s()).token).toBe('t2');
  });

  it('fails closed on an endpoint that answers without a session', async () => {
    const s = sessionFromEndpoint('/api/session', {}, async () => new Response('{}', { status: 200 }));
    await expect(s()).rejects.toThrow('without a session');
  });
});

describe('scopeCss', () => {
  it('moves page-level selectors onto the shadow host', () => {
    expect(scopeCss(':root{--a:1}html,body{margin:0}.cds--x :root{}')).toBe(':host{--a:1}:host,:host{margin:0}.cds--x :host{}');
    expect(scopeCss('.htmlish{} .bodyclass{}')).toBe('.htmlish{} .bodyclass{}');
  });
});
