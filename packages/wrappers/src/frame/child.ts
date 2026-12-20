// Frame side of the iframe embed (served from the elements origin under a strict CSP). It renders one
// element, gets its session from the embedding page over postMessage, and reports only outcomes and
// its height back. The embedding origin must be one the vendor allowed; the CSP's frame-ancestors says
// the same to the browser.
import { ElementError, cachedSession, mount, type SessionInfo } from '@facet/runtime/element';
import type { ElementPreset, Kits } from '../preset';
import { asParentMessage, type FrameToParent } from './protocol';

export interface FrameOptions {
  readonly presets: readonly ElementPreset[];
  readonly kits: Kits;
  /** Origins allowed to embed elements (checked here and by frame-ancestors). */
  readonly allowedParents: readonly string[];
  /** Gateways a session may point at; a session naming another host is refused. */
  readonly allowedGateways: readonly string[];
  readonly root: HTMLElement;
  readonly timeoutMs?: number;
}

export function startFrame(opts: FrameOptions): void {
  const q = new URLSearchParams(window.location.search);
  const parentOrigin = q.get('parent') ?? '';
  const preset = opts.presets.find((p) => p.element === q.get('element'));
  const fail = (text: string) => {
    const p = document.createElement('p');
    p.textContent = text;
    p.setAttribute('role', 'alert');
    opts.root.replaceChildren(p);
  };
  if (window.parent === window) return fail('This page shows an element inside another page.');
  if (!opts.allowedParents.includes(parentOrigin)) return fail('This page is not allowed to embed elements.');
  if (preset === undefined) return fail('Unknown element.');

  const parent = window.parent;
  const send = (m: FrameToParent) => parent.postMessage(m, parentOrigin);
  let nextId = 1;
  const waiting = new Map<number, { resolve: (s: SessionInfo) => void; reject: (e: Error) => void }>();

  window.addEventListener('message', (ev) => {
    if (ev.source !== parent || ev.origin !== parentOrigin) return;
    const m = asParentMessage(ev.data);
    if (m === undefined) return;
    // Messages arrive asynchronously, after `handle` below is set.
    if (m.type === 'reload') return handle.reload();
    const w = waiting.get(m.id);
    if (w === undefined) return;
    waiting.delete(m.id);
    if (m.type === 'session-error') return w.reject(new ElementError(401, 'no_session', 'Could not start an element session.'));
    if (!opts.allowedGateways.includes(new URL(m.session.gateway).origin)) return w.reject(new ElementError(400, 'bad_gateway', 'The session names a gateway this frame does not trust.'));
    w.resolve(m.session);
  });

  const session = cachedSession(
    () =>
      new Promise<SessionInfo>((resolve, reject) => {
        const id = nextId++;
        waiting.set(id, { resolve, reject });
        send({ facet: 1, type: 'session-request', id });
        setTimeout(() => {
          if (waiting.delete(id)) reject(new ElementError(504, 'no_session', 'The page did not provide an element session.'));
        }, opts.timeoutMs ?? 10_000);
      }),
  );

  const sendSize = () => send({ facet: 1, type: 'size', height: document.documentElement.scrollHeight });
  const version = q.get('version') ?? preset.pin;
  const now = q.get('now');
  const handle = mount(opts.root, {
    element: preset.element,
    session,
    ...(opts.kits.bundle === undefined ? {} : { bundle: opts.kits.bundle }),
    ...(opts.kits.neutral === undefined ? {} : { neutral: opts.kits.neutral }),
    ...(preset.component === undefined ? {} : { component: preset.component }),
    ...(version === null || version === undefined || version === 'current' ? {} : { pin: version }),
    ...(now === null || !/^\d+$/.test(now) ? {} : { now: Number(now) }),
    onEvent: (event) => {
      send({ facet: 1, type: 'event', event });
      // Browsers throttle ResizeObserver in offscreen cross-origin frames; report after each change too.
      setTimeout(sendSize, 50);
    },
  });
  new ResizeObserver(sendSize).observe(document.body);
}
