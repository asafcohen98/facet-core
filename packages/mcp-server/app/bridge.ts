// The element app's only way out. The element core speaks HTTP to "the gateway"; inside an assistant
// there is no network (the resource's CSP has no connect-src), so this fetch turns each gateway call into
// a call of the app-only `facet_gateway` tool on the MCP server, which adds the person's element session
// server-side. The app holds no token (principle 2): the session below is a placeholder.
import type { FetchFn, SessionInfo } from '@facet/runtime/element';

export const GATEWAY_TOOL = 'facet_gateway';
/** Not a host: nothing is ever fetched from it. */
export const PLACEHOLDER_GATEWAY = 'https://gateway.facet.invalid';
const PIN_HEADER = 'facet-element-version';

export interface ToolCaller {
  callServerTool(params: { name: string; arguments: Record<string, unknown> }): Promise<{ isError?: boolean | undefined; structuredContent?: unknown }>;
}

/** The session the element core asks for. It carries no credential. */
export const placeholderSession = (): Promise<SessionInfo> =>
  Promise.resolve({ token: 'held-by-the-mcp-server', expiresAt: '9999-12-31T00:00:00.000Z', gateway: PLACEHOLDER_GATEWAY });

function headerOf(init: RequestInit | undefined, name: string): string | undefined {
  const h = init?.headers;
  if (h === undefined) return undefined;
  if (h instanceof Headers) return h.get(name) ?? undefined;
  if (Array.isArray(h)) return h.find(([k]) => k.toLowerCase() === name)?.[1];
  const r = h as Record<string, string>;
  return Object.entries(r).find(([k]) => k.toLowerCase() === name)?.[1];
}

const NULL_BODY = new Set([101, 204, 205, 304]);

export function toolFetch(app: ToolCaller): FetchFn {
  return async (input, init) => {
    const url = new URL(input);
    if (url.origin !== PLACEHOLDER_GATEWAY) throw new TypeError('element apps have no network access');
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'POST') throw new TypeError(`unsupported method ${method}`);
    const pin = headerOf(init, PIN_HEADER);
    let body: unknown;
    if (typeof init?.body === 'string' && init.body !== '') body = JSON.parse(init.body) as unknown;
    const res = await app.callServerTool({
      name: GATEWAY_TOOL,
      arguments: {
        method,
        path: `${url.pathname}${url.search}`,
        ...(body === undefined ? {} : { body }),
        ...(pin === undefined ? {} : { pin }),
      },
    });
    const sc = (typeof res.structuredContent === 'object' && res.structuredContent !== null ? res.structuredContent : {}) as { status?: unknown; body?: unknown };
    const status = typeof sc.status === 'number' && sc.status >= 200 && sc.status <= 599 ? sc.status : 502;
    const payload = NULL_BODY.has(status) || sc.body === undefined ? null : JSON.stringify(sc.body);
    return new Response(payload, { status, headers: { 'content-type': 'application/json' } });
  };
}

export interface ElementConfig {
  readonly element: string;
  readonly title: string;
  readonly pin?: string;
  readonly component?: string;
  readonly filters: readonly string[];
}

/** Reads the per-element configuration the server embedded; anything malformed fails closed. */
export function readConfig(doc: Document): ElementConfig | undefined {
  const raw = doc.getElementById('facet-element-config')?.textContent;
  if (raw === undefined || raw === null) return undefined;
  try {
    const c = JSON.parse(raw) as Partial<ElementConfig>;
    if (typeof c.element !== 'string' || typeof c.title !== 'string' || !Array.isArray(c.filters)) return undefined;
    return {
      element: c.element,
      title: c.title,
      ...(typeof c.pin === 'string' ? { pin: c.pin } : {}),
      ...(typeof c.component === 'string' ? { component: c.component } : {}),
      filters: c.filters.filter((f): f is string => typeof f === 'string'),
    };
  } catch {
    return undefined;
  }
}

/** Filters from the tool result (the server already kept only declared ones), limited to this element's. */
export function filtersFrom(cfg: ElementConfig, structured: unknown): Record<string, string> {
  const f = (structured as { filters?: unknown } | undefined)?.filters;
  if (typeof f !== 'object' || f === null) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f as Record<string, unknown>)) if (cfg.filters.includes(k) && typeof v === 'string') out[k] = v;
  return out;
}
