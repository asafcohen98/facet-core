// A company's own component inside the agent. Cordon's generic widget app is the default for every widget;
// a company can point a widget at its own single-file MCP App instead (CORDON_WIDGET_APPS). That page talks
// to Cordon only through the host's bridge (facet_payload / facet_refresh / facet_act / facet_version), so
// every render and action still passes the same gates. Its CSP allows no network, so it cannot reach
// anything else either.

export type AppHtml = (widget: string) => string | Promise<string>;

export interface CompanyAppsOptions {
  readonly fetch?: typeof fetch;
  readonly cacheMs?: number;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  readonly warn?: (message: string) => void;
}

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Parses `widget=url` pairs (comma or newline separated). Unknown widgets and unsafe URLs are refused. */
export function parseCompanyApps(spec: string | undefined, widgets: readonly string[]): ReadonlyMap<string, URL> {
  const out = new Map<string, URL>();
  for (const part of (spec ?? '').split(/[,\n]/).map((s) => s.trim()).filter((s) => s !== '')) {
    const eq = part.indexOf('=');
    const widget = eq < 0 ? '' : part.slice(0, eq).trim();
    const raw = eq < 0 ? '' : part.slice(eq + 1).trim();
    if (!widgets.includes(widget)) throw new Error(`CORDON_WIDGET_APPS: "${widget}" is not a widget in the manifest`);
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error(`CORDON_WIDGET_APPS: "${raw}" is not a URL`);
    }
    if (!(url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL.has(url.hostname)))) {
      throw new Error(`CORDON_WIDGET_APPS: ${widget} must use https (http only for localhost)`);
    }
    if (url.username !== '' || url.password !== '') throw new Error(`CORDON_WIDGET_APPS: ${widget} URL must not carry credentials`);
    out.set(widget, url);
  }
  return out;
}

/** Serves the company's page for the widgets it named and Cordon's generic app for the rest, or when the page can't be fetched. */
export function companyAppHtml(apps: ReadonlyMap<string, URL>, fallback: (widget: string) => string, opts: CompanyAppsOptions = {}): AppHtml {
  const doFetch = opts.fetch ?? fetch;
  const cacheMs = opts.cacheMs ?? 5 * 60_000;
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const now = opts.now ?? Date.now;
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const cache = new Map<string, { html: string; at: number }>();

  const load = async (widget: string, url: URL): Promise<string> => {
    const res = await doFetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'text/html' } });
    if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
    if (!(res.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')) throw new Error('not text/html');
    const body = await res.arrayBuffer();
    if (body.byteLength > maxBytes) throw new Error(`larger than ${String(maxBytes)} bytes`);
    const html = new TextDecoder().decode(body);
    cache.set(widget, { html, at: now() });
    return html;
  };

  return async (widget) => {
    const url = apps.get(widget);
    if (url === undefined) return fallback(widget);
    const hit = cache.get(widget);
    if (hit !== undefined && now() - hit.at < cacheMs) return hit.html;
    try {
      return await load(widget, url);
    } catch (e) {
      warn(`Cordon: the company's app for ${widget} (${url.origin}) could not be loaded (${e instanceof Error ? e.message : String(e)}); ${hit === undefined ? 'showing the generic widget' : 'showing the last copy'}`);
      return hit?.html ?? fallback(widget);
    }
  };
}

/** Where a company page in parts keeps them: beside it, as <name>.parts.json (what `pnpm widget:extract` writes). */
export function partsUrl(page: URL): URL {
  const u = new URL(page.href);
  u.pathname = /\.html?$/i.test(u.pathname) ? u.pathname.replace(/\.html?$/i, '.parts.json') : `${u.pathname}.parts.json`;
  u.search = '';
  u.hash = '';
  return u;
}

/**
 * The parts of the company's pages that come in parts, for facet_part: fetched from beside the page the
 * first time one is asked for, and kept as long as its page. A page with no parts file has no parts.
 */
export function companyAppParts(apps: ReadonlyMap<string, URL>, opts: CompanyAppsOptions = {}): (widget: string, file: string) => Promise<string | undefined> {
  const doFetch = opts.fetch ?? fetch;
  const cacheMs = opts.cacheMs ?? 5 * 60_000;
  const maxBytes = opts.maxBytes ?? 64 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const cache = new Map<string, { parts: Promise<ReadonlyMap<string, string>>; at: number }>();

  const load = async (widget: string, url: URL): Promise<ReadonlyMap<string, string>> => {
    try {
      const res = await doFetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
      if (res.status === 404) return new Map();
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
      const body = await res.arrayBuffer();
      if (body.byteLength > maxBytes) throw new Error(`larger than ${String(maxBytes)} bytes`);
      const doc = JSON.parse(new TextDecoder().decode(body)) as { parts?: unknown };
      const parts = new Map<string, string>();
      if (doc.parts !== null && typeof doc.parts === 'object') for (const [k, v] of Object.entries(doc.parts)) if (typeof v === 'string') parts.set(k, v);
      return parts;
    } catch (e) {
      warn(`Cordon: the parts of the company's app for ${widget} (${url.origin}) could not be loaded (${e instanceof Error ? e.message : String(e)})`);
      cache.delete(widget);
      return new Map();
    }
  };

  return async (widget, file) => {
    const page = apps.get(widget);
    if (page === undefined) return undefined;
    let hit = cache.get(widget);
    if (hit === undefined || now() - hit.at >= cacheMs) {
      hit = { parts: load(widget, partsUrl(page)), at: now() };
      cache.set(widget, hit);
    }
    return (await hit.parts).get(file);
  };
}
