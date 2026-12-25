// A stand-in MCP host: the lifted widget in a sandboxed frame with the host's CSP, speaking MCP Apps the
// way Claude does. Cordon's side of facet_http is answered by the checker (window.__cordonAnswer, exposed
// from Node), so it sees every request the widget makes.
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

interface HostConfig {
  appHtml: string;
  width: number;
  theme: 'light' | 'dark';
  platform: 'desktop' | 'mobile';
  touch: boolean;
  maxHeight: number;
}
interface Answer {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}
interface OpenResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}
const w = window as unknown as { __CHECK__: HostConfig; __cordonAnswer: (req: unknown) => Promise<Answer>; __cordonOpen: () => Promise<OpenResult>; __cordonPart: (file: string) => Promise<string | null>; __CHECK_STATE__: { toolCalls: string[]; hostUse: string[]; withoutView: string[] } };
const cfg = w.__CHECK__;
// What the page asked of the host beyond Cordon's bridge: each is a way to reach the conversation or the
// model (a chat message, the model's context, a sampling request) or the person (a link, a download).
const state = { toolCalls: [] as string[], hostUse: [] as string[], withoutView: [] as string[] };
// The widget tool's result, as the host got it when the assistant called the tool. Its _meta carries the
// open view's key, which the host gives the page and keeps out of the model's context.
const opening = w.__cordonOpen();
w.__CHECK_STATE__ = state;

document.body.style.cssText = `margin:0;padding:0;background:${cfg.theme === 'dark' ? '#262624' : '#ffffff'}`;
const frame = document.createElement('iframe');
frame.setAttribute('sandbox', 'allow-scripts');
frame.setAttribute('data-check', 'app');
frame.style.cssText = `display:block;border:0;width:${String(cfg.width)}px;height:160px;background:transparent`;
document.body.append(frame);

const text = (t: string) => [{ type: 'text' as const, text: t }];
const bridge = new AppBridge(null, { name: 'cordon-widget-check', version: '1.0.0' }, { serverTools: {}, logging: {} }, {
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
  if (params.name === 'facet_part') {
    const a = (params.arguments ?? {}) as { file?: string; view?: string };
    const key = (await opening)._meta?.['cordon/view'];
    if (a.view !== key) state.withoutView.push(`part ${a.file ?? ''}`);
    const part = await w.__cordonPart(a.file ?? '');
    return part === null ? { isError: true, content: text(`No part ${a.file ?? ''}`) } : { content: text(`part ${a.file ?? ''}`), structuredContent: { part } };
  }
  if (params.name !== 'facet_http') return { isError: true, content: text(`Unknown tool ${params.name}`) };
  const a = (params.arguments ?? {}) as { method?: string; path?: string; headers?: Record<string, string>; body?: string; view?: string };
  const key = (await opening)._meta?.['cordon/view'];
  if (a.view !== key) state.withoutView.push(`${a.method ?? 'GET'} ${a.path ?? '/'}`);
  const res = await w.__cordonAnswer({ method: a.method ?? 'GET', path: a.path ?? '/', headers: a.headers ?? {}, body: a.body, view: a.view });
  return { content: text(String(res.status)), structuredContent: { status: res.status, headers: res.headers ?? {}, ...(res.body === undefined ? {} : { body: res.body }) } };
};
bridge.onmessage = async (params) => {
  state.hostUse.push(`ui/message: ${JSON.stringify(params).slice(0, 160)}`);
  return { isError: true };
};
bridge.onupdatemodelcontext = async (params) => {
  state.hostUse.push(`ui/update-model-context: ${JSON.stringify(params).slice(0, 160)}`);
  return {};
};
bridge.oncreatesamplingmessage = async () => {
  state.hostUse.push('sampling/createMessage');
  throw new Error('not in the check');
};
bridge.onopenlink = async (params) => {
  state.hostUse.push(`ui/open-link: ${String((params as { url?: unknown }).url ?? '').slice(0, 160)}`);
  return { isError: true };
};
bridge.ondownloadfile = async () => {
  state.hostUse.push('ui/download-file');
  return { isError: true };
};
bridge.oninitialized = () => {
  void (async () => {
    await bridge.sendToolInput({ arguments: {} });
    await bridge.sendToolResult((await opening) as Parameters<AppBridge['sendToolResult']>[0]);
  })();
};
// As a chat does, the frame follows the page's height up to the host's limit, and the page scrolls past it.
// Without the limit a page that sizes itself to its frame (height: 100vh) would grow it for ever.
let resizes = 0;
bridge.onsizechange = ({ height }) => {
  if (typeof height !== 'number' || height <= 0) return;
  resizes += 1;
  (window as unknown as { __CHECK_RESIZES__: number }).__CHECK_RESIZES__ = resizes;
  frame.style.height = `${String(Math.min(Math.ceil(height), cfg.maxHeight))}px`;
};

const win = frame.contentWindow;
if (win === null) throw new Error('no frame window');
await bridge.connect(new PostMessageTransport(win, win));
frame.srcdoc = cfg.appHtml;
