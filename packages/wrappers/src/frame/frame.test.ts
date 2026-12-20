import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { embedFrame } from './parent';
import { startFrame } from './child';
import { asFrameMessage, asParentMessage } from './protocol';

describe('frame protocol', () => {
  it('accepts only well-formed Facet messages', () => {
    expect(asFrameMessage({ facet: 1, type: 'session-request', id: 3 })).toEqual({ facet: 1, type: 'session-request', id: 3 });
    expect(asFrameMessage({ facet: 1, type: 'size', height: Infinity })).toBeUndefined();
    expect(asFrameMessage({ type: 'session-request', id: 3 })).toBeUndefined();
    expect(asFrameMessage('hello')).toBeUndefined();
    expect(asParentMessage({ facet: 1, type: 'session', id: 1, session: { token: 't' } })).toBeUndefined();
    const ok = asParentMessage({ facet: 1, type: 'session', id: 1, session: { token: 't', expiresAt: 'x', gateway: 'http://gw', extra: 'dropped' } });
    expect(ok).toEqual({ facet: 1, type: 'session', id: 1, session: { token: 't', expiresAt: 'x', gateway: 'http://gw' } });
  });
});

describe('embedFrame (customer page side)', () => {
  beforeEach(() => document.body.replaceChildren());
  afterEach(() => vi.unstubAllGlobals());

  it('creates a sandboxed iframe on the elements origin and refuses a same-origin frame', () => {
    const c = document.body.appendChild(document.createElement('div'));
    const f = embedFrame(c, { frameUrl: 'http://elements.test/frame.html', element: 'halvard.hosts', sessionUrl: '/api/session', version: '1.0.0' });
    expect(f.iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    const src = new URL(f.iframe.src);
    expect(src.origin).toBe('http://elements.test');
    expect(src.searchParams.get('element')).toBe('halvard.hosts');
    expect(src.searchParams.get('parent')).toBe(window.location.origin);
    expect(src.searchParams.get('version')).toBe('1.0.0');
    f.destroy();
    expect(() => embedFrame(c, { frameUrl: `${window.location.origin}/frame.html`, element: 'halvard.hosts', sessionUrl: '/s' })).toThrow(/separate origin/);
  });

  it('answers session requests only from its own frame window and the elements origin', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ token: 'tok', expiresAt: new Date(Date.now() + 600_000).toISOString(), gateway: 'http://gw.test' }), { status: 200 }));
    const c = document.body.appendChild(document.createElement('div'));
    const events: string[] = [];
    const f = embedFrame(c, { frameUrl: 'http://elements.test/frame.html', element: 'halvard.hosts', sessionUrl: '/api/session', fetch: fetchSpy, onEvent: (e) => events.push(e.type) });
    // happy-dom loads no iframe pages; stand in for the frame's window.
    const posted: { m: unknown; origin: string }[] = [];
    const win = { postMessage: (m: unknown, origin: string) => void posted.push({ m, origin }) } as unknown as Window;
    Object.defineProperty(f.iframe, 'contentWindow', { value: win });
    const send = (data: unknown, origin: string, source: unknown) => window.dispatchEvent(new MessageEvent('message', { data, origin, source: source as MessageEventSource }));
    send({ facet: 1, type: 'session-request', id: 1 }, 'http://evil.test', win);
    send({ facet: 1, type: 'session-request', id: 2 }, 'http://elements.test', window);
    send({ facet: 1, type: 'event', event: { type: 'ready', element: 'halvard.hosts', renderer: 'vendor' } }, 'http://elements.test', win);
    send({ facet: 1, type: 'size', height: 420 }, 'http://elements.test', win);
    send({ facet: 1, type: 'session-request', id: 3 }, 'http://elements.test', win);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(posted[0]?.origin).toBe('http://elements.test');
    expect(posted[0]?.m).toMatchObject({ facet: 1, type: 'session', id: 3, session: { token: 'tok', gateway: 'http://gw.test' } });
    expect(events).toEqual(['ready']);
    expect(f.iframe.style.height).toBe('420px');
    f.destroy();
  });
});

describe('startFrame (elements origin side)', () => {
  it('renders nothing but a refusal outside an allowed parent', () => {
    const root = document.body.appendChild(document.createElement('div'));
    startFrame({ presets: [{ element: 'halvard.hosts', title: 'Hosts' }], kits: {}, allowedParents: ['http://customer.test'], allowedGateways: ['http://gw.test'], root });
    expect(root.textContent).toMatch(/inside another page/);
    expect(root.shadowRoot).toBeNull();
  });
});
