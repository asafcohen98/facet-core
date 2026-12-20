// mount(): the one entry point every wrapper (React, Vue, Angular, mount.js, iframe) calls. It renders
// the element into a shadow root on the host node, so styles are isolated in both directions.
import { createRoot, type Root } from 'react-dom/client';
import { ElementClient, sessionFromEndpoint, type FetchFn, type SessionSource } from './client';
import { ElementView } from './ElementView';
import type { ElementEvent, NeutralKit, VendorBundle } from './types';

export interface MountOptions {
  /** Element name, e.g. `halvard.hosts`. */
  readonly element: string;
  /**
   * Where the element gets its session: the customer backend's endpoint (`{ url, body }`, POSTed from the
   * page's own origin), or a function (used by the iframe, which asks its parent).
   */
  readonly session: { readonly url: string; readonly body?: Record<string, unknown> } | SessionSource;
  readonly bundle?: VendorBundle;
  readonly neutral?: NeutralKit;
  readonly component?: string;
  /** Element version the embed was built for. */
  readonly pin?: string;
  readonly onEvent?: (e: ElementEvent) => void;
  readonly now?: number;
  readonly fetch?: FetchFn;
  /** List filters by query parameter, e.g. `{ severity: 'critical' }`. Undeclared ones are ignored. */
  readonly filters?: Readonly<Record<string, string>>;
}

export interface ElementHandle {
  /** Fetch again (after something changed elsewhere). */
  reload(): void;
  /** Unmount and remove the shadow content. */
  destroy(): void;
}

export function mount(host: HTMLElement, opts: MountOptions): ElementHandle {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.replaceChildren();
  const container = document.createElement('div');
  shadow.appendChild(container);
  const session: SessionSource = typeof opts.session === 'function' ? opts.session : sessionFromEndpoint(opts.session.url, opts.session.body, opts.fetch);
  const client = new ElementClient({ session, ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.pin ? { pin: opts.pin } : {}) });
  const root: Root = createRoot(container);
  let reloadKey = 0;
  const render = () =>
    root.render(
      <ElementView
        element={opts.element}
        client={client}
        host={host}
        reloadKey={reloadKey}
        {...(opts.bundle ? { bundle: opts.bundle } : {})}
        {...(opts.neutral ? { neutral: opts.neutral } : {})}
        {...(opts.component ? { component: opts.component } : {})}
        {...(opts.onEvent ? { onEvent: opts.onEvent } : {})}
        {...(opts.now !== undefined ? { now: opts.now } : {})}
        {...(opts.filters !== undefined ? { filters: opts.filters } : {})}
      />,
    );
  render();
  host.setAttribute('data-facet-mounted', opts.element);
  return {
    reload: () => {
      reloadKey += 1;
      render();
    },
    destroy: () => {
      // A wrapper may destroy while its own framework is rendering (React effect cleanups); unmount
      // the element's root right after, and clear the shadow root now.
      setTimeout(() => root.unmount(), 0);
      shadow.replaceChildren();
      host.removeAttribute('data-facet-mounted');
    },
  };
}
