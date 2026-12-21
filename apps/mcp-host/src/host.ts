// A reference MCP Apps host, for development and end-to-end tests. It signs in as one of the demo
// company's people (a token from the company's IdP, mocked by the proxy's demo routes), connects to
// Facet's MCP server with it, lists the tools a model would see (never the app-only ones), calls the one
// chosen, and renders its app the way the MCP Apps spec asks web hosts to: a sandbox proxy on another
// origin, the app in an opaque-origin frame under its declared CSP, JSON-RPC over postMessage through
// AppBridge. Text from tools and apps is rendered as text.
import { AppBridge, PostMessageTransport, getToolUiResourceUri, isToolVisibilityAppOnly } from '@modelcontextprotocol/ext-apps/app-bridge';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const MCP_URL = import.meta.env.VITE_FACET_MCP_URL ?? 'http://127.0.0.1:4100/mcp';
const SANDBOX_URL = import.meta.env.VITE_FACET_MCP_SANDBOX_URL ?? 'http://127.0.0.1:5178/';
/** The demo company's sign-in, mocked by the proxy (development only). */
const IDP_URL = import.meta.env.VITE_FACET_PROXY_URL ?? 'http://127.0.0.1:4000';
type Person = string;
const names = new Map<string, string>();

async function signIn(person: Person): Promise<string> {
  const res = await fetch(new URL('/demo/token', IDP_URL), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: person }) });
  if (!res.ok) throw new Error('sign-in failed');
  return ((await res.json()) as { token: string }).token;
}

async function loadPeople(): Promise<void> {
  const res = await fetch(new URL('/demo/state', IDP_URL));
  const state = (await res.json()) as { users: { id: string; name: string; tenantId: string }[]; tenants: { id: string; name: string }[] };
  const tenantName = new Map(state.tenants.map((t) => [t.id, t.name]));
  whoSelect.replaceChildren(...state.users.map((u) => {
    names.set(u.id, u.name);
    const o = el('option', { text: `${u.name}, ${tenantName.get(u.tenantId) ?? u.tenantId}` });
    o.value = u.id;
    return o;
  }));
}

type Tool = Awaited<ReturnType<Client['listTools']>>['tools'][number];
type ToolResult = Awaited<ReturnType<Client['callTool']>>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const transcript = $<HTMLOListElement>('transcript');
const status = $<HTMLParagraphElement>('status');
const whoSelect = $<HTMLSelectElement>('who');
const toolSelect = $<HTMLSelectElement>('tool');

let client: Client | undefined;
let tools = new Map<string, Tool>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: { className?: string; text?: string; testid?: string } = {}, ...children: Node[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (props.className !== undefined) e.className = props.className;
  if (props.text !== undefined) e.textContent = props.text;
  if (props.testid !== undefined) e.dataset.testid = props.testid;
  e.append(...children);
  return e;
}

const sendButton = $<HTMLButtonElement>('send');

async function connect(person: Person): Promise<void> {
  // A Send before the server answers would go nowhere, so the button waits for the connection.
  sendButton.disabled = true;
  await client?.close();
  status.textContent = 'Connecting to the MCP server…';
  const c = new Client({ name: 'facet-reference-host', version: '0.7.0' });
  const token = await signIn(person);
  await c.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  client = c;
  const listed = (await c.listTools()).tools;
  tools = new Map(listed.map((t) => [t.name, t]));
  // What a model would be offered: never the app-only tools.
  toolSelect.replaceChildren(...listed.filter((t) => !isToolVisibilityAppOnly(t)).map((t) => {
    const o = el('option', { text: `${t.title ?? t.name} (${t.name})` });
    o.value = t.name;
    return o;
  }));
  // The console opens the host on the widget it is showing (?tool=invoices).
  const wanted = new URLSearchParams(location.search).get('tool');
  if (wanted !== null && [...toolSelect.options].some((o) => o.value === wanted)) toolSelect.value = wanted;
  document.body.dataset.connected = person;
  sendButton.disabled = false;
  status.textContent = `Connected as ${names.get(person) ?? person}. ${String(toolSelect.options.length)} tools offered to the assistant.`;
}

/** Renders a tool's app under the turn, through the sandbox proxy. */
async function renderApp(turn: HTMLElement, c: Client, tool: Tool, args: Record<string, unknown>, result: ToolResult): Promise<void> {
  const uri = getToolUiResourceUri(tool);
  if (uri === undefined) return;
  const frame = el('iframe', { className: 'app-frame', testid: 'app-frame' });
  frame.title = `${tool.title ?? tool.name} app`;
  frame.dataset.tool = tool.name;
  // The proxy needs its own origin to tell the host apart; it never gets the host's.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  turn.append(frame);

  const bridge = new AppBridge(c, { name: 'facet-reference-host', version: '0.6.0' }, { openLinks: {}, serverTools: {}, logging: {} }, {
    hostContext: { theme: 'light', displayMode: 'inline', platform: 'web', locale: 'en-GB', availableDisplayModes: ['inline'] },
  });
  bridge.onsizechange = ({ height }) => {
    if (typeof height === 'number' && height > 0) frame.style.height = `${String(Math.min(Math.ceil(height), 720))}px`;
  };
  bridge.onsandboxready = async () => {
    const read = await c.readResource({ uri });
    const content = read.contents[0] as { text?: string; _meta?: { ui?: { csp?: Record<string, string[]> } } } | undefined;
    if (typeof content?.text !== 'string') return;
    await bridge.sendSandboxResourceReady({ html: content.text, ...(content._meta?.ui?.csp === undefined ? {} : { csp: content._meta.ui.csp }) });
  };
  bridge.oninitialized = () => {
    frame.dataset.state = 'initialized';
    void bridge.sendToolInput({ arguments: args }).then(() => bridge.sendToolResult(result as Parameters<AppBridge['sendToolResult']>[0]));
  };
  const win = frame.contentWindow;
  if (win === null) throw new Error('app frame has no window');
  await bridge.connect(new PostMessageTransport(win, win));
  // Apps may call only tools offered to apps (MCP Apps visibility), and only this server's.
  const forward = bridge.oncalltool;
  bridge.oncalltool = async (params, extra) => {
    const t = tools.get(params.name);
    const vis = (t?._meta?.ui as { visibility?: string[] } | undefined)?.visibility ?? ['model', 'app'];
    if (t === undefined || !vis.includes('app') || forward === undefined) throw new Error(`Tool ${params.name} is not available to apps.`);
    return forward(params, extra);
  };
  frame.src = `${SANDBOX_URL}?host=${encodeURIComponent(location.origin)}`;
}

async function send(say: string, name: string, argsText: string): Promise<void> {
  const c = client;
  const tool = tools.get(name);
  if (c === undefined || tool === undefined || isToolVisibilityAppOnly(tool)) return;
  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(argsText === '' ? '{}' : argsText) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
    args = parsed as Record<string, unknown>;
  } catch {
    status.textContent = 'Arguments must be a JSON object.';
    return;
  }
  if (say.trim() !== '') transcript.append(el('li', { className: 'turn user', testid: 'user-turn' }, el('div', { className: 'who-said', text: 'You' }), document.createTextNode(say)));
  const turn = el('li', { className: 'turn assistant', testid: 'assistant-turn' },
    el('div', { className: 'who-said', text: 'Assistant' }),
    document.createTextNode('Called '), el('code', { text: name }), document.createTextNode(' with '), el('code', { text: JSON.stringify(args) }));
  transcript.append(turn);
  status.textContent = `Calling ${name}…`;
  const result = await c.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text?: string }> | undefined)?.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n') ?? '';
  turn.append(el('p', { className: 'result', text, testid: 'tool-result' }));
  turn.dataset.isError = String(result.isError === true);
  await renderApp(turn, c, tool, args, result);
  status.textContent = '';
}

$<HTMLFormElement>('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  void send($<HTMLInputElement>('say').value, toolSelect.value, $<HTMLInputElement>('args').value).catch((err: unknown) => {
    status.textContent = `The call failed: ${err instanceof Error ? err.message : String(err)}`;
  });
});
whoSelect.addEventListener('change', () => void connect(whoSelect.value));

const asked = new URLSearchParams(location.search).get('as');
void loadPeople().then(() => {
  if (asked !== null && names.has(asked)) whoSelect.value = asked;
  return connect(whoSelect.value);
}).catch((err: unknown) => {
  status.textContent = `Could not connect: ${err instanceof Error ? err.message : String(err)}`;
});
