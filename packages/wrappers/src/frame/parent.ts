// Customer-page side of the iframe embed: a sandboxed iframe on the elements origin. The page fetches the
// element session from its own backend (same origin) and hands it to the frame on request; nothing else
// crosses. Messages are accepted only from that iframe's window and the elements origin.
import { sessionFromEndpoint, type ElementEvent, type FetchFn } from '@facet/runtime/element';
import { asFrameMessage, type ParentToFrame } from './protocol';

export interface FrameEmbedOptions {
  /** The element frame page on the elements origin, e.g. `https://elements.example/frame.html`. */
  readonly frameUrl: string;
  readonly element: string;
  readonly sessionUrl: string;
  readonly sessionBody?: Record<string, unknown>;
  readonly version?: string;
  readonly title?: string;
  readonly onEvent?: (e: ElementEvent) => void;
  readonly fetch?: FetchFn;
}

export interface FrameHandle {
  readonly iframe: HTMLIFrameElement;
  reload(): void;
  destroy(): void;
}

export function embedFrame(container: HTMLElement, opts: FrameEmbedOptions): FrameHandle {
  const url = new URL(opts.frameUrl, window.location.href);
  const frameOrigin = url.origin;
  if (frameOrigin === window.location.origin) throw new Error('Element frames must be served from a separate origin.');
  url.searchParams.set('element', opts.element);
  url.searchParams.set('parent', window.location.origin);
  if (opts.version !== undefined) url.searchParams.set('version', opts.version);

  const iframe = document.createElement('iframe');
  // Its own origin (allow-same-origin keeps the elements origin, so the gateway's CORS list applies);
  // no top navigation, no popups, no forms.
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.title = opts.title ?? opts.element;
  iframe.style.cssText = 'width:100%;border:0;display:block;min-height:120px';
  iframe.src = url.toString();
  container.appendChild(iframe);

  const session = sessionFromEndpoint(opts.sessionUrl, opts.sessionBody, opts.fetch);
  const post = (m: ParentToFrame) => iframe.contentWindow?.postMessage(m, frameOrigin);

  const listening = new AbortController();
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== iframe.contentWindow || ev.origin !== frameOrigin) return;
    const m = asFrameMessage(ev.data);
    if (m === undefined) return;
    if (m.type === 'session-request') {
      session().then(
        (s) => post({ facet: 1, type: 'session', id: m.id, session: s }),
        () => post({ facet: 1, type: 'session-error', id: m.id }),
      );
    } else if (m.type === 'size') {
      iframe.style.height = `${String(Math.max(120, Math.ceil(m.height)))}px`;
    } else {
      opts.onEvent?.(m.event);
    }
  }, { signal: listening.signal });
  return {
    iframe,
    reload: () => post({ facet: 1, type: 'reload' }),
    destroy: () => {
      listening.abort();
      iframe.remove();
    },
  };
}
