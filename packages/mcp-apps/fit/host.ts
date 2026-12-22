// A stand-in MCP host for the fit check. It puts the company's page in a sandboxed frame with the host's
// CSP, speaks MCP Apps to it the way Claude does (host context, the tool result, Cordon's app-only tools),
// and records what happened. It answers with a sample payload and never acts on anything.
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

interface FitConfig {
  width: number;
  theme: 'light' | 'dark';
  platform: 'desktop' | 'mobile';
  touch: boolean;
  maxHeight: number;
  appHtml: string;
  payload: unknown;
}
const cfg = (window as unknown as { __FIT__: FitConfig }).__FIT__;
const VIEW = 'fit-check-open-view-key';
const state = { initialized: false, toolCalls: [] as string[], withoutView: [] as string[], sizes: [] as { width?: number | undefined; height?: number | undefined }[] };
(window as unknown as { __FIT_STATE__: typeof state }).__FIT_STATE__ = state;

document.body.style.cssText = `margin:0;padding:0;background:${cfg.theme === 'dark' ? '#262624' : '#ffffff'}`;
const frame = document.createElement('iframe');
frame.setAttribute('sandbox', 'allow-scripts');
frame.setAttribute('data-fit', 'app');
frame.style.cssText = `display:block;border:0;width:${String(cfg.width)}px;height:120px;background:transparent`;
document.body.append(frame);

const text = (t: string) => [{ type: 'text' as const, text: t }];
const bridge = new AppBridge(null, { name: 'cordon-fit-check', version: '1.0.0' }, { serverTools: {}, openLinks: {}, logging: {} }, {
  hostContext: {
    theme: cfg.theme,
    platform: cfg.platform,
    displayMode: 'inline',
    availableDisplayModes: ['inline'],
    containerDimensions: { width: cfg.width, maxHeight: cfg.maxHeight },
    deviceCapabilities: { touch: cfg.touch, hover: !cfg.touch },
    locale: 'en-US',
  },
});
bridge.oncalltool = async (params) => {
  state.toolCalls.push(params.name);
  // Cordon refuses a widget-only call without the open view's key; record it, then answer as usual.
  if ((params.arguments as { view?: unknown } | undefined)?.view !== VIEW) state.withoutView.push(params.name);
  switch (params.name) {
    case 'facet_payload':
    case 'facet_refresh':
      return { content: text('Payload delivered.'), structuredContent: { payload: cfg.payload } };
    case 'facet_act':
      return { content: text('Fit check: nothing was sent.'), structuredContent: { outcome: { outcome: 'executed', reason: 'Fit check: nothing was sent.', rule: 'fit-check' } } };
    case 'facet_version':
      return { content: text('ok'), structuredContent: { version: 1 } };
    default:
      return { isError: true, content: text(`Unknown tool ${params.name}`) };
  }
};
bridge.onsizechange = ({ width, height }) => {
  state.sizes.push({ width, height });
  if (typeof height === 'number' && height > 0) frame.style.height = `${String(Math.ceil(height))}px`;
};
bridge.oninitialized = () => {
  state.initialized = true;
  void bridge.sendToolResult({ content: text('Showing it to the person.'), structuredContent: { renderId: 'fit-check', widget: 'fit-check' }, _meta: { 'cordon/view': VIEW } });
};

// Listen before the page loads, so its first message is not missed. The frame's window stays the same object
// when its document changes.
const win = frame.contentWindow;
if (win === null) throw new Error('no frame window');
await bridge.connect(new PostMessageTransport(win, win));
frame.srcdoc = cfg.appHtml;
