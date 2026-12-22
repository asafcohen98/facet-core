// A stand-in MCP host for the browser check: the lifted widget in a sandboxed frame with the host's CSP,
// speaking MCP Apps the way Claude does. It answers facet_http with the stand-in gateway, so the check sees
// every request the widget makes and that none of them leaves the page another way.
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import { watchpostGateway } from './gateway';

const cfg = (window as unknown as { __CHECK__: { appHtml: string } }).__CHECK__;
const gateway = watchpostGateway();
const state = { toolCalls: [] as string[], seen: gateway.seen };
(window as unknown as { __CHECK_STATE__: typeof state }).__CHECK_STATE__ = state;

const frame = document.createElement('iframe');
frame.setAttribute('sandbox', 'allow-scripts');
frame.setAttribute('data-check', 'app');
frame.style.cssText = 'display:block;border:0;width:720px;height:480px';
document.body.append(frame);

const text = (t: string) => [{ type: 'text' as const, text: t }];
const bridge = new AppBridge(null, { name: 'cordon-widget-check', version: '1.0.0' }, { serverTools: {}, logging: {} }, {
  hostContext: { theme: 'light', platform: 'desktop', displayMode: 'inline', availableDisplayModes: ['inline'], containerDimensions: { width: 720, maxHeight: 900 }, locale: 'en-US' },
});
bridge.oncalltool = async (params) => {
  state.toolCalls.push(params.name);
  if (params.name !== 'facet_http') return { isError: true, content: text(`Unknown tool ${params.name}`) };
  const a = (params.arguments ?? {}) as { method?: string; path?: string; headers?: Record<string, string>; body?: string };
  const res = await gateway.answer({ method: a.method ?? 'GET', path: a.path ?? '/', headers: a.headers ?? {}, body: a.body });
  return { content: text(`${String(res.status)}`), structuredContent: { status: res.status, headers: res.headers ?? {}, ...(res.body === undefined ? {} : { body: res.body }) } };
};
bridge.onsizechange = ({ height }) => {
  if (typeof height === 'number' && height > 0) frame.style.height = `${String(Math.ceil(height))}px`;
};

const win = frame.contentWindow;
if (win === null) throw new Error('no frame window');
await bridge.connect(new PostMessageTransport(win, win));
frame.srcdoc = cfg.appHtml;
