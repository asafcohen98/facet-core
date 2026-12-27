// Runs inside the agent, before any of the app's own code. Every request the app makes to its own API
// (fetch, XMLHttpRequest and libraries built on them, such as axios) becomes a call to Cordon through the
// agent's MCP bridge, so the app reaches nothing but Cordon, and Cordon decides what each answer holds.
// Any other destination (analytics, a third-party API, a websocket) is refused here, and the host's CSP
// refuses it again if something slips past.
import { PART_TOOL } from './parts';

/** A request the app made to its own API, by method and path (with query). */
export interface CordonRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body?: string | undefined;
}

/** Cordon's answer, shaped like the app's API answer. */
export interface CordonResponse {
  readonly status: number;
  readonly headers?: Record<string, string> | undefined;
  readonly body?: string | undefined;
}

export type CordonTransport = (req: CordonRequest) => Promise<CordonResponse>;

export interface CordonNetworkConfig {
  /** The app's API origins, such as https://api.watchpost.example. */
  readonly apiOrigins: readonly string[];
  /** Whether relative URLs (/api/...) are the app's API too, as in most single-page apps. */
  readonly relative?: boolean | undefined;
  /** How to reach Cordon. Inside an agent this is the MCP bridge; tests pass a stand-in. */
  readonly transport: CordonTransport;
}

export interface CordonNetwork {
  /** Requests refused because they were not for the app's API, as origin plus path. */
  readonly blocked: string[];
  /** Requests sent to Cordon, as METHOD path. */
  readonly sent: string[];
  /**
   * Only while the widget check records (`__CORDON_RECORD__`): which fields of each JSON answer the page
   * read, by "METHOD path" (query left off), as field paths with `[]` for a list (`pets[].name`).
   * `manifest:suggest` adds those the manifest does not map yet.
   */
  readonly reads: Record<string, string[]>;
}

/** Names a page's code or its framework reads off any value: never a field of the answer. */
const NOT_A_FIELD = /^(then|toJSON|constructor|length|prototype|valueOf|toString|hasOwnProperty|\$\$typeof|@@.*|__.*)$/;
const MAX_READS = 300;

/**
 * Wraps a parsed JSON answer so that each field the page reads off it is noted, leaves only: a read that
 * finds a plain value, or nothing at all (a field the answer lacks). Arrays read by index note `[]`.
 */
function recordReads(value: unknown, note: (path: string) => void, prefix = '', depth = 0): unknown {
  if (typeof value !== 'object' || value === null || depth > 8) return value;
  const kids = new Map<PropertyKey, unknown>();
  return new Proxy(value, {
    get(target, key, receiver) {
      const v: unknown = Reflect.get(target, key, receiver);
      if (typeof key !== 'string') return v;
      const isArr = Array.isArray(target);
      if (isArr && !/^\d+$/.test(key)) return v;
      if (!isArr && (NOT_A_FIELD.test(key) || !/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(key) || (v !== undefined && !Object.hasOwn(target, key)))) return v;
      const path = isArr ? `${prefix}[]` : prefix === '' ? key : `${prefix}.${key}`;
      if (typeof v !== 'object' || v === null) {
        note(path);
        return v;
      }
      if (!kids.has(key)) kids.set(key, recordReads(v, note, path, depth + 1));
      return kids.get(key);
    },
  });
}

/** The MCP App tool that carries the app's API calls to Cordon. */
export const HTTP_TOOL = 'facet_http';
export { PART_TOOL };
/** Where the widget tool's result carries the open view's key: `_meta`, which the host gives the page and not the model. */
export const VIEW_META = 'cordon/view';

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:/i;

/** Where a URL goes: the app's API (by path), or refused. */
export function routeUrl(cfg: Pick<CordonNetworkConfig, 'apiOrigins' | 'relative'>, raw: string): { path: string } | { blocked: string } {
  if (!ABSOLUTE.test(raw) && !raw.startsWith('//')) {
    if (cfg.relative === true && raw.startsWith('/')) return { path: raw };
    return { blocked: raw };
  }
  let url: URL;
  try {
    url = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
  } catch {
    return { blocked: raw };
  }
  if (cfg.apiOrigins.includes(url.origin)) return { path: `${url.pathname}${url.search}` };
  return { blocked: `${url.origin}${url.pathname}` };
}

function headersOf(h: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (h === undefined) return out;
  new Headers(h).forEach((v, k) => {
    // Credentials never ride along: Cordon signs the person in through the agent's own connection.
    if (k !== 'authorization' && k !== 'cookie') out[k] = v;
  });
  return out;
}

async function bodyText(body: unknown): Promise<string | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof Blob) return body.text();
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body as ArrayBuffer);
  throw new TypeError('Cordon: this request body type is not supported inside an agent');
}

/** A Storage kept in memory, for the life of the page. */
export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (k: string) => items.get(String(k)) ?? null,
    setItem: (k: string, v: string) => void items.set(String(k), String(v)),
    removeItem: (k: string) => void items.delete(String(k)),
    clear: () => items.clear(),
  };
}

/**
 * A host may sandbox the page without an origin of its own, where reading localStorage or sessionStorage
 * throws. Apps read them as they start (a theme, a saved token), so there each is one kept in memory.
 */
export function keepStorageInPage(g: typeof globalThis): void {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      void g[name];
    } catch {
      Object.defineProperty(g, name, { value: memoryStorage(), configurable: true, enumerable: true });
    }
  }
}

/**
 * Inside an agent the page has no origin of its own (location.origin is the string "null"), and an app that
 * builds its API's address with `new URL(apiUrl, location.origin)` throws there, even for an address that
 * needs no base. So a base that can't be read is left out when the address is whole without it.
 */
export function keepUrlsWorking(g: typeof globalThis): void {
  const Real = g.URL;
  if ((Real as { __cordon?: true }).__cordon === true) return;
  const canParse = (u: unknown, base?: unknown) => {
    try {
      new Real(u as string, base as string | undefined);
      return true;
    } catch {
      return false;
    }
  };
  class CordonURL extends Real {
    static readonly __cordon = true;
    constructor(url: string | URL, base?: string | URL) {
      if (base !== undefined && !canParse(base) && canParse(url)) super(url);
      else super(url, base);
    }
  }
  g.URL = CordonURL as unknown as typeof URL;
}

/**
 * Inside an agent the page sits in a sandboxed frame without forms, so the browser refuses a form's own
 * submission, before the app ever hears of it: a search box's "Find" button does nothing. So a press on a
 * submit button (or Enter in a field, which presses it) sends the app its submit event here, after the
 * browser's own checks of the fields, and the browser's navigation never starts.
 */
export function keepFormsInPage(g: typeof globalThis): void {
  g.addEventListener('click', (e) => {
    const el = e.target as Element | null;
    const b = el?.closest?.('button, input[type="submit" i], input[type="image" i]') as HTMLButtonElement | HTMLInputElement | null | undefined;
    const form = b?.form;
    // After the app's own click handlers: one that cancels the press keeps the form unsent, as in a browser.
    if (e.defaultPrevented || b === null || b === undefined || form === null || form === undefined || b.type.toLowerCase() !== 'submit' && b.type.toLowerCase() !== 'image' || b.disabled) return;
    e.preventDefault();
    if (!form.noValidate && !b.formNoValidate && !form.reportValidity()) return;
    const Submit = (g as { SubmitEvent?: typeof SubmitEvent }).SubmitEvent;
    form.dispatchEvent(Submit === undefined ? new Event('submit', { bubbles: true, cancelable: true }) : new Submit('submit', { bubbles: true, cancelable: true, submitter: b }));
  });
  // A submit event, ours or one the browser still sends, never navigates the frame.
  g.addEventListener('submit', (e) => { e.preventDefault(); }, { capture: true });
}

export function installCordonNetwork(cfg: CordonNetworkConfig, g: typeof globalThis = globalThis): CordonNetwork {
  const net: CordonNetwork = { blocked: [], sent: [], reads: {} };
  const recording = (g as unknown as { __CORDON_RECORD__?: unknown }).__CORDON_RECORD__ === true;
  // While recording: answer bodies by text, so a page that parses the text itself (Angular, axios) is seen too.
  const answered = new Map<string, string>();
  const wrap = (call: string, value: unknown) => {
    const seen = new Set(net.reads[call] ?? []);
    return recordReads(value, (p) => {
      if (seen.has(p) || seen.size >= MAX_READS) return;
      seen.add(p);
      net.reads[call] = [...seen];
    });
  };
  if (recording) {
    const parse = JSON.parse.bind(JSON);
    JSON.parse = ((text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown) => {
      const v: unknown = parse(text, reviver);
      const call = typeof text === 'string' ? answered.get(text) : undefined;
      return call === undefined ? v : wrap(call, v);
    }) as typeof JSON.parse;
  }
  const callOf = (method: string, path: string) => `${method} ${path.split('?')[0] ?? path}`;
  const remember = (method: string, path: string, body: string | undefined) => {
    if (!recording || body === undefined || body.length > 2_000_000) return;
    if (answered.size > 200) answered.clear();
    answered.set(body, callOf(method, path));
  };
  const refuse = (where: string) => {
    net.blocked.push(where);
    return new TypeError(`Cordon kept this page from reaching ${where}: inside an agent it talks only to Cordon.`);
  };
  const send = async (req: CordonRequest): Promise<CordonResponse> => {
    net.sent.push(`${req.method} ${req.path}`);
    return cfg.transport(req);
  };

  g.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const isReq = typeof Request !== 'undefined' && input instanceof Request;
    const raw = isReq ? input.url : String(input);
    const to = routeUrl(cfg, raw);
    if ('blocked' in to) throw refuse(to.blocked);
    const method = (init?.method ?? (isReq ? input.method : 'GET')).toUpperCase();
    const headers = headersOf(init?.headers ?? (isReq ? input.headers : undefined));
    const body = init?.body !== undefined ? await bodyText(init.body) : isReq && method !== 'GET' && method !== 'HEAD' ? await input.text() : undefined;
    const res = await send({ method, path: to.path, headers, body });
    const nullBody = res.status === 204 || res.status === 205 || res.status === 304 || method === 'HEAD';
    const out = new Response(nullBody ? null : (res.body ?? ''), { status: res.status, headers: res.headers ?? {} });
    if (recording && !nullBody) {
      remember(method, to.path, res.body);
      const text = out.text.bind(out);
      Object.defineProperty(out, 'json', { configurable: true, value: async () => JSON.parse(await text()) as unknown });
    }
    return out;
  };

  g.XMLHttpRequest = class CordonXMLHttpRequest extends EventTarget {
    static readonly UNSENT = 0;
    static readonly OPENED = 1;
    static readonly HEADERS_RECEIVED = 2;
    static readonly LOADING = 3;
    static readonly DONE = 4;
    readyState = 0;
    status = 0;
    statusText = '';
    responseText = '';
    responseType: XMLHttpRequestResponseType = '';
    responseURL = '';
    timeout = 0;
    withCredentials = false;
    upload = new EventTarget();
    onreadystatechange: ((ev: Event) => unknown) | null = null;
    onload: ((ev: Event) => unknown) | null = null;
    onerror: ((ev: Event) => unknown) | null = null;
    onabort: ((ev: Event) => unknown) | null = null;
    onloadend: ((ev: Event) => unknown) | null = null;
    ontimeout: ((ev: Event) => unknown) | null = null;
    #method = 'GET';
    #url = '';
    #headers: Record<string, string> = {};
    #resHeaders: Record<string, string> = {};
    #aborted = false;
    get response(): unknown {
      if (this.responseType === 'json') {
        try {
          return JSON.parse(this.responseText) as unknown;
        } catch {
          return null;
        }
      }
      return this.responseText;
    }
    #fire(type: string) {
      const ev = new Event(type);
      const handler = (this as unknown as Record<string, ((e: Event) => unknown) | null>)[`on${type}`];
      if (typeof handler === 'function') handler.call(this, ev);
      this.dispatchEvent(ev);
    }
    #state(n: number) {
      this.readyState = n;
      this.#fire('readystatechange');
    }
    open(method: string, url: string | URL) {
      this.#method = method.toUpperCase();
      this.#url = String(url);
      this.#state(1);
    }
    setRequestHeader(k: string, v: string) {
      const key = k.toLowerCase();
      if (key !== 'authorization' && key !== 'cookie') this.#headers[key] = v;
    }
    getResponseHeader(k: string): string | null {
      return this.#resHeaders[k.toLowerCase()] ?? null;
    }
    getAllResponseHeaders(): string {
      return Object.entries(this.#resHeaders).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    }
    overrideMimeType() {}
    abort() {
      this.#aborted = true;
      this.#fire('abort');
      this.#fire('loadend');
    }
    send(body?: Document | XMLHttpRequestBodyInit | null) {
      const to = routeUrl(cfg, this.#url);
      if ('blocked' in to) {
        refuse(to.blocked);
        queueMicrotask(() => {
          this.#state(4);
          this.#fire('error');
          this.#fire('loadend');
        });
        return;
      }
      void bodyText(body ?? undefined)
        .then((text) => send({ method: this.#method, path: to.path, headers: this.#headers, body: text }))
        .then((res) => {
          if (this.#aborted) return;
          this.status = res.status;
          this.responseURL = this.#url;
          this.#resHeaders = Object.fromEntries(Object.entries(res.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
          this.responseText = res.body ?? '';
          remember(this.#method, to.path, res.body);
          this.#state(2);
          this.#state(3);
          this.#state(4);
          this.#fire('load');
          this.#fire('loadend');
        })
        .catch(() => {
          if (this.#aborted) return;
          this.#state(4);
          this.#fire('error');
          this.#fire('loadend');
        });
    }
  } as unknown as typeof XMLHttpRequest;

  // Channels Cordon does not carry yet: refused outright.
  if (typeof g.navigator !== 'undefined' && 'sendBeacon' in g.navigator) {
    Object.defineProperty(g.navigator, 'sendBeacon', { configurable: true, value: (url: string | URL) => (refuse(String(url)), false) });
  }
  for (const name of ['WebSocket', 'EventSource'] as const) {
    if (name in g) {
      Object.defineProperty(g, name, {
        configurable: true,
        writable: true,
        value: function CordonRefused(url: string | URL): never {
          throw refuse(String(url));
        },
      });
    }
  }
  return net;
}

/** The part of the MCP Apps bridge (`App`) the transport uses. Set it up before `app.connect()`. */
export interface CordonBridge {
  callServerTool(req: { name: string; arguments: Record<string, unknown> }): Promise<{ isError?: boolean | undefined; structuredContent?: unknown }>;
  /** When present (as on `App`), the transport reads the open view's key from the tool result; a handler already set still runs. */
  ontoolresult?: unknown;
}

/**
 * The transport inside an agent: the app's API call goes to Cordon's MCP server as the facet_http tool,
 * with the open view's key from the widget tool's result. Cordon refuses facet_http without that key, so
 * a model that calls the tool itself gets nothing. Calls made before the result arrives wait for it.
 */
export function mcpTransport(bridge: CordonBridge, opts: { waitMs?: number } = {}): CordonTransport & { receive(result: unknown): void; part(file: string): Promise<string> } {
  let view: string | undefined;
  let waiters: (() => void)[] = [];
  const receive = (result: unknown) => {
    const key = ((result as { _meta?: Record<string, unknown> } | undefined)?._meta)?.[VIEW_META];
    if (typeof key !== 'string' || key === '') return;
    view = key;
    for (const w of waiters) w();
    waiters = [];
  };
  if ('ontoolresult' in bridge) {
    const target = bridge as { ontoolresult?: unknown };
    const before = target.ontoolresult;
    target.ontoolresult = (result: unknown) => {
      receive(result);
      if (typeof before === 'function') (before as (r: unknown) => void)(result);
    };
  }
  const opened = () => (view !== undefined ? Promise.resolve(view) : new Promise<string | undefined>((resolve) => {
    const t = setTimeout(() => resolve(view), opts.waitMs ?? 15_000);
    waiters.push(() => {
      clearTimeout(t);
      resolve(view);
    });
  }));
  const send = async (req: CordonRequest): Promise<CordonResponse> => {
    const key = await opened();
    if (key === undefined) return { status: 502, body: JSON.stringify({ error: 'Cordon did not open this view' }) };
    const res = await bridge.callServerTool({ name: HTTP_TOOL, arguments: { method: req.method, path: req.path, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }), view: key } });
    const sc = res.structuredContent as { status?: unknown; headers?: unknown; body?: unknown } | undefined;
    if (res.isError === true || sc === undefined || typeof sc.status !== 'number') return { status: 502, body: JSON.stringify({ error: 'Cordon did not answer this request' }) };
    return { status: sc.status, headers: (sc.headers ?? {}) as Record<string, string>, body: typeof sc.body === 'string' ? sc.body : undefined };
  };
  // One part of a page too large for one file (see parts.ts), with the same key.
  const part = async (file: string): Promise<string> => {
    const key = await opened();
    if (key === undefined) throw new Error('Cordon did not open this view');
    const res = await bridge.callServerTool({ name: PART_TOOL, arguments: { file, view: key } });
    const sc = res.structuredContent as { part?: unknown } | undefined;
    if (res.isError === true || typeof sc?.part !== 'string') throw new Error(`Cordon did not send part ${file}`);
    return sc.part;
  };
  return Object.assign(send, { receive, part });
}
