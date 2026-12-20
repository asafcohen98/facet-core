// The sandbox proxy (MCP Apps spec, web hosts): a page on its own origin, framed by the host, that loads
// the app's HTML into an inner iframe with an opaque origin (sandbox="allow-scripts", no same-origin)
// and the CSP the resource declared. It relays JSON-RPC between the host and the app and nothing else:
// messages are accepted only from the host page (by origin and window) and from its own inner frame.
import { withCsp, type ResourceCsp } from '../src/csp';

const READY = 'ui/notifications/sandbox-proxy-ready';
const RESOURCE = 'ui/notifications/sandbox-resource-ready';

const hosts = (import.meta.env.VITE_FACET_MCP_HOST_ORIGINS ?? 'http://127.0.0.1:5177').split(',').map((s: string) => s.trim());
const host = new URLSearchParams(location.search).get('host') ?? '';

function refuse(text: string) {
  const p = document.createElement('p');
  p.textContent = text;
  document.body.replaceChildren(p);
}

if (window.parent === window) refuse('This page runs only inside an MCP host.');
else if (!hosts.includes(host)) refuse('This host is not allowed to use this sandbox.');
else {
  let inner: HTMLIFrameElement | undefined;
  window.addEventListener('message', (ev) => {
    if (ev.origin === host && ev.source === window.parent) {
      const m = ev.data as { method?: unknown; params?: { html?: unknown; csp?: ResourceCsp } } | null;
      if (m?.method === RESOURCE) {
        if (inner !== undefined || typeof m.params?.html !== 'string') return;
        inner = document.createElement('iframe');
        // Fixed: the host cannot widen it. Opaque origin, no forms, no popups, no top navigation.
        inner.setAttribute('sandbox', 'allow-scripts');
        inner.setAttribute('title', 'MCP App');
        inner.srcdoc = withCsp(m.params.html, m.params.csp);
        document.body.replaceChildren(inner);
        return;
      }
      // The inner frame is a sandboxed srcdoc with an opaque origin, which no target origin can name; the
      // window reference is the one we created, and its CSP (connect-src 'none') keeps what it receives in.
      // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration, facet-postmessage-wildcard-origin
      inner?.contentWindow?.postMessage(ev.data, '*');
      return;
    }
    // From the app: an opaque origin, so match the window itself.
    if (inner !== undefined && ev.source === inner.contentWindow && ev.origin === 'null') window.parent.postMessage(ev.data, host);
  });
  window.parent.postMessage({ jsonrpc: '2.0', method: READY, params: {} }, host);
}
