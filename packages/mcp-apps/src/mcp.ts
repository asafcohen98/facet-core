// MCP Apps adapter. Each manifest widget becomes an app tool with a `ui://facet/<widget>` resource. The
// model-facing tool result carries only the model view (`toModel` fields, no capabilities); the full
// redacted payload goes to the app through an app-only tool, keyed by the render, for the same person.
// Every render and action goes through the proxy with the person's own token, so the two gates and the
// audit log apply exactly as on the web (surface `mcp`). The app itself has no network.
//
// Every widget-only tool also needs the open view's key. Cordon puts it in the widget tool result's
// `_meta`, which hosts hand to the widget and keep out of the model's context, so a model that calls a
// widget-only tool directly (a host that ignores app-only visibility) is refused: it never had the key.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { modelView, type UiPayload } from '@facet/contract';
import type { Manifest } from '@facet/manifest';
import { asConnection, type GraphqlBridge, type GraphqlRequest } from './graphql-bridge';
import { HTTP_TOOL, listBody, recordOf, wrapAt, type HttpTargets } from './http-bridge';

export const SERVER_INFO = { name: 'cordon', version: '0.7.0' } as const;
export const PAYLOAD_TOOL = 'facet_payload';
/** The app-only tool that hands a company page in parts (one too large for one file) its next part. */
export const PART_TOOL = 'facet_part';
export const ACT_TOOL = 'facet_act';
export const VERSION_TOOL = 'facet_version';
export const REFRESH_TOOL = 'facet_refresh';
/** Where the widget tool's result carries the open view's key (in `_meta`, not shown to the model). */
export const VIEW_META = 'cordon/view';
/** How long an open view's key works. */
export const VIEW_TTL_MS = 8 * 60 * 60_000;

/** The app has no network: everything goes through the host's postMessage bridge. */
export const APP_UI_META = { csp: { connectDomains: [] as string[], resourceDomains: [] as string[] }, prefersBorder: true } as const;

export interface ProxyClient {
  call(token: string, path: '/v1/render' | '/v1/actions' | '/v1/context', body: unknown): Promise<{ status: number; body: unknown }>;
  get(token: string, path: '/v1/changes'): Promise<{ status: number; body: unknown }>;
}

export function httpProxyClient(baseUrl: string, doFetch: typeof fetch = fetch): ProxyClient {
  return {
    async call(token, path, body) {
      const res = await doFetch(new URL(path, baseUrl), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-facet-surface': 'mcp' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as unknown };
    },
    async get(token, path) {
      const res = await doFetch(new URL(path, baseUrl), { headers: { authorization: `Bearer ${token}`, 'x-facet-surface': 'mcp' }, signal: AbortSignal.timeout(5000) });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as unknown };
    },
  };
}

/**
 * Rendered payloads waiting for their app, per person, for the lifetime of their capabilities, and what
 * was asked for each render (widget and parameters, no data) for a while longer, so an open widget can
 * be rendered again when the company's flags or policy change.
 */
export class PayloadCache {
  private readonly items = new Map<string, { owner: string; payload: UiPayload; expires: number }>();
  private readonly requests = new Map<string, { owner: string; widget: string; params: Record<string, string>; expires: number }>();
  private readonly latestByWidget = new Map<string, { payload: UiPayload; params: Record<string, string>; expires: number }>();
  private readonly used = new Set<string>();
  private readonly viewSecret: Buffer;
  /**
   * `viewSecret` signs open views' keys, so any instance of the server can check a key another one made.
   * Give every instance the same one (CORDON_VIEW_SECRET); without it each process makes its own.
   */
  constructor(private readonly clock: () => number = Date.now, viewSecret?: string) {
    this.viewSecret = viewSecret === undefined || viewSecret === '' ? randomBytes(32) : Buffer.from(viewSecret, 'utf8');
  }
  private viewSig(owner: string, widget: string, expires: string): Buffer {
    return createHmac('sha256', this.viewSecret).update(`cordon-view\n${owner}\n${widget}\n${expires}`).digest();
  }
  /** A key for the widget the assistant just opened for this person. Only the widget's page gets it. */
  openView(owner: string, widget: string): string {
    const expires = (this.clock() + VIEW_TTL_MS).toString(36);
    return `${Buffer.from(widget, 'utf8').toString('base64url')}.${expires}.${this.viewSig(owner, widget, expires).toString('base64url')}`;
  }
  /** The widget an open view shows, if the key is this person's and still good. */
  view(owner: string, key: string): string | undefined {
    const [w, expires, sig, extra] = key.split('.');
    if (w === undefined || expires === undefined || sig === undefined || extra !== undefined) return undefined;
    if (!/^[0-9a-z]{1,12}$/.test(expires) || parseInt(expires, 36) < this.clock()) return undefined;
    const widget = Buffer.from(w, 'base64url').toString('utf8');
    const given = Buffer.from(sig, 'base64url');
    const want = this.viewSig(owner, widget, expires);
    return given.length === want.length && timingSafeEqual(given, want) ? widget : undefined;
  }
  /** The last render of a widget for this person, while its capabilities live (for a lifted widget's calls). */
  putLatest(owner: string, widget: string, payload: UiPayload, params: Record<string, string>): void {
    const now = this.clock();
    for (const [k, v] of this.latestByWidget) if (v.expires < now) this.latestByWidget.delete(k);
    if (this.used.size > 10_000) this.used.clear();
    this.latestByWidget.set(`${owner}:${widget}`, { payload, params, expires: now + 80_000 });
  }
  latest(owner: string, widget: string): { payload: UiPayload; params: Record<string, string> } | undefined {
    const hit = this.latestByWidget.get(`${owner}:${widget}`);
    if (hit === undefined || hit.expires < this.clock()) return undefined;
    return { payload: hit.payload, params: hit.params };
  }
  /** Capabilities are single-use: a lifted widget's second press renders again for a fresh one. */
  markUsed(capability: string): void {
    this.used.add(capability);
  }
  isUsed(capability: string): boolean {
    return this.used.has(capability);
  }
  put(owner: string, payload: UiPayload, request?: { widget: string; params: Record<string, string> }): void {
    const now = this.clock();
    for (const [k, v] of this.items) if (v.expires < now) this.items.delete(k);
    for (const [k, v] of this.requests) if (v.expires < now) this.requests.delete(k);
    this.items.set(payload.renderId, { owner, payload, expires: now + 90_000 });
    if (request !== undefined) this.requests.set(payload.renderId, { owner, ...request, expires: now + 30 * 60_000 });
  }
  take(owner: string, renderId: string): UiPayload | undefined {
    const hit = this.items.get(renderId);
    if (hit === undefined || hit.owner !== owner || hit.expires < this.clock()) return undefined;
    return hit.payload;
  }
  request(owner: string, renderId: string): { widget: string; params: Record<string, string> } | undefined {
    const hit = this.requests.get(renderId);
    if (hit === undefined || hit.owner !== owner || hit.expires < this.clock()) return undefined;
    return { widget: hit.widget, params: hit.params };
  }
}

export interface FacetMcpDeps {
  readonly manifest: Manifest;
  readonly proxy: ProxyClient;
  readonly cache: PayloadCache;
  /** The page for a widget: Cordon's generic app, or the company's own (see company-apps). */
  readonly appHtml: (widget: string) => string | Promise<string>;
  /** How the company's API calls map to the manifest, for lifted widgets (facet_http). Omit to leave it off. */
  readonly http?: HttpTargets | undefined;
  /** For a company API in GraphQL: how its app's own queries map to the manifest (facet_http too). */
  readonly graphql?: GraphqlBridge | undefined;
  /** One part of a company page too large for one file (see company-apps), or undefined if it has none by that name. */
  readonly appPart?: ((widget: string, file: string) => Promise<string | undefined>) | undefined;
}

const text = (t: string): CallToolResult['content'] => [{ type: 'text', text: t }];
/**
 * Whose cache entries and open views these are: the person the token names (issuer and subject), so a
 * refreshed token, or another instance of this server, still finds them. The proxy verifies the token on
 * every render and action; a token it does not accept gets nothing, whatever it names. A token that is
 * not a JWT counts as itself.
 */
export function ownerOf(token: string): string {
  const parts = token.split('.');
  if (parts.length === 3) {
    try {
      const claims = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as { iss?: unknown; sub?: unknown };
      if (typeof claims.sub === 'string' && claims.sub !== '') return `jwt:${typeof claims.iss === 'string' ? claims.iss : ''}\n${claims.sub}`;
    } catch {
      // not a JWT: fall through
    }
  }
  return `token:${createHash('sha256').update(token).digest('hex')}`;
}

export function createFacetMcpServer(deps: FacetMcpDeps, token: string): McpServer {
  const owner = ownerOf(token);
  const server = new McpServer(SERVER_INFO, {
    capabilities: { tools: {}, resources: {} },
    instructions:
      'Cordon widgets show the company\'s data to the signed-in person inside the conversation, under the company\'s own permissions, flags and rules. '
      + 'Call a widget tool to show it. You receive a summary with only the fields the company allows models to see. '
      + 'Actions are buttons inside the widget that the person confirms; you cannot run them.',
  });

  for (const [id, w] of Object.entries(deps.manifest.widgets)) {
    const uri = `ui://facet/${id}`;
    const input = z.object(Object.fromEntries(w.source.params.map((p) => [p, z.string().max(200).optional().describe(`Filter by ${p} (a name or an id; part of one is enough). Leave it out to show everything.`)])));
    registerAppTool(server, id, {
      title: w.title,
      description: `Show ${w.title} to the person, filtered and redacted for their role. Actions: ${Object.values(w.actions).map((a) => a.label).join(', ') || 'none'} (buttons the person confirms).`,
      inputSchema: input,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: uri } },
    }, async (args: Record<string, string | undefined>) => {
      const params = Object.fromEntries(Object.entries(args).filter((e): e is [string, string] => typeof e[1] === 'string'));
      const res = await deps.proxy.call(token, '/v1/render', { widget: id, params });
      const payload = (res.body as { payload?: UiPayload }).payload;
      if (res.status !== 200 || payload === undefined) return { isError: true, content: text(`${w.title} could not be shown (${String(res.status)}).`) };
      deps.cache.put(owner, payload, { widget: id, params });
      return {
        content: text(`Showing ${w.title} to the person. Summary for you: ${JSON.stringify(modelView(payload))}`),
        structuredContent: { renderId: payload.renderId, widget: id },
        _meta: { [VIEW_META]: deps.cache.openView(owner, id) },
      };
    });
    registerAppResource(server, `${w.title} widget`, uri, { description: `The ${w.title} widget`, mimeType: RESOURCE_MIME_TYPE, _meta: { ui: APP_UI_META } }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await deps.appHtml(id), _meta: { ui: APP_UI_META } }],
    }));
  }

  // App-only tools: hosts must not offer them to the model. Even if one did, each needs the open view's
  // key, which only the widget's page received; and they only return a payload already rendered for this
  // person, or pass a capability to the Action Gate, which re-checks everything.
  const viewArg = z.string().min(16).max(400).describe('The open view\'s key, from the widget tool result.');
  const opened = (key: string) => deps.cache.view(owner, key);
  const notOpen = (): CallToolResult => ({ isError: true, content: text('Only the widget open in this conversation can call this.') });
  registerAppTool(server, PAYLOAD_TOOL, {
    title: 'Cordon payload (widget apps only)',
    description: 'Used by Cordon widget apps. Not for the assistant.',
    inputSchema: z.object({ renderId: z.string().min(1).max(64), view: viewArg }),
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ renderId, view }: { renderId: string; view: string }) => {
    const widget = opened(view);
    if (widget === undefined || deps.cache.request(owner, renderId)?.widget !== widget) return notOpen();
    const payload = deps.cache.take(owner, renderId);
    return payload === undefined
      ? { isError: true, content: text('This view expired; ask again.') }
      : { content: text('Payload delivered to the widget.'), structuredContent: { payload } };
  });

  registerAppTool(server, VERSION_TOOL, {
    title: 'Cordon change counter (widget apps only)',
    description: 'Used by Cordon widget apps to notice that flags, policy or the manifest changed. Not for the assistant.',
    inputSchema: z.object({ view: viewArg }),
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ view }: { view: string }) => {
    if (opened(view) === undefined) return notOpen();
    const res = await deps.proxy.get(token, '/v1/changes');
    const version = (res.body as { version?: unknown }).version;
    return res.status === 200 && typeof version === 'number' ? { content: text('ok'), structuredContent: { version } } : { isError: true, content: text('No change counter.') };
  });

  registerAppTool(server, REFRESH_TOOL, {
    title: 'Cordon refresh (widget apps only)',
    description: 'Used by Cordon widget apps to render an open widget again after a change. Not for the assistant.',
    inputSchema: z.object({ renderId: z.string().min(1).max(64), view: viewArg }),
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ renderId, view }: { renderId: string; view: string }) => {
    const widget = opened(view);
    if (widget === undefined) return notOpen();
    const req = deps.cache.request(owner, renderId);
    if (req !== undefined && req.widget !== widget) return notOpen();
    if (req === undefined) return { isError: true, content: text('This view expired; ask again.') };
    const res = await deps.proxy.call(token, '/v1/render', { widget: req.widget, params: req.params });
    const payload = (res.body as { payload?: UiPayload }).payload;
    if (res.status !== 200 || payload === undefined) return { isError: true, content: text('Could not render again.') };
    deps.cache.put(owner, payload, req);
    return { content: text('Rendered again for the widget.'), structuredContent: { payload } };
  });

  registerAppTool(server, ACT_TOOL, {
    title: 'Cordon action (widget apps only)',
    description: 'Used by Cordon widget apps when the person confirms an action. Not for the assistant.',
    inputSchema: z.object({ capability: z.string().min(1).max(4096), input: z.record(z.string(), z.unknown()), view: viewArg }),
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ capability, input, view }: { capability: string; input: Record<string, unknown>; view: string }) => {
    if (opened(view) === undefined) return notOpen();
    const res = await deps.proxy.call(token, '/v1/actions', { capability, input });
    const out = res.body as { outcome?: string; reason?: string };
    return { content: text(`Action ${out.outcome ?? 'failed'}: ${out.reason ?? ''}`), structuredContent: { outcome: res.body } };
  });

  // A lifted widget's own API calls (see http-bridge). Only calls the manifest maps are answered, each
  // through the Render or Action Gate with this person's token.
  const http = deps.http;
  const gql = deps.graphql;
  if (http !== undefined || gql !== undefined) {
    const answer = (status: number, json?: unknown): CallToolResult => ({
      content: text(String(status)),
      structuredContent: { status, headers: { 'content-type': 'application/json' }, ...(json === undefined ? {} : { body: JSON.stringify(json) }) },
    });
    const render = async (widget: string, params: Record<string, string>): Promise<{ status: number; payload?: UiPayload }> => {
      const res = await deps.proxy.call(token, '/v1/render', { widget, params });
      const payload = (res.body as { payload?: UiPayload }).payload;
      if (res.status !== 200 || payload === undefined) return { status: res.status === 200 ? 502 : res.status };
      deps.cache.put(owner, payload, { widget, params });
      deps.cache.putLatest(owner, widget, payload, params);
      return { status: 200, payload };
    };
    // Background settings around the open widget: only the fields the manifest lists, checked and logged by the proxy.
    const context = async (key: string, params: Record<string, string>, open: string): Promise<{ status: number; data?: unknown; error?: string }> => {
      const res = await deps.proxy.call(token, '/v1/context', { key, params, widget: open });
      const out = res.body as { data?: unknown; reason?: string };
      return res.status === 200 ? { status: 200, data: out.data ?? null } : { status: res.status, error: out.reason ?? 'Cordon could not read this.' };
    };
    const rowIn = (p: UiPayload | undefined, id: string) => (p?.kind === 'table' || p?.kind === 'detail' ? p.rows.find((x) => x.id === id) : undefined);
    // An action: the capability Cordon minted for this record and action when it rendered the list.
    const act = async (widget: string, action: string, recordId: string, input: Record<string, unknown>): Promise<{ status: number; json?: unknown; error?: string }> => {
      const w = deps.manifest.widgets[widget];
      const find = (p: UiPayload | undefined) => (p === undefined || p.kind === 'unavailable' ? undefined : p.rows.find((x) => x.id === recordId)?.actions.find((a) => a.id === action));
      let last = deps.cache.latest(owner, widget);
      let cap = find(last?.payload);
      if (cap === undefined || deps.cache.isUsed(cap.capability)) {
        // No fresh capability: render again with the same parameters, so the gates decide afresh.
        const again = await render(widget, last?.params ?? {});
        last = again.payload === undefined ? undefined : { payload: again.payload, params: last?.params ?? {} };
        cap = find(last?.payload);
      }
      if (cap === undefined) return { status: 403, error: `${w?.actions[action]?.label ?? 'This action'} is not available to you for this record.` };
      deps.cache.markUsed(cap.capability);
      const res = await deps.proxy.call(token, '/v1/actions', { capability: cap.capability, input, lifted: true });
      const out = res.body as { outcome?: string; reason?: string; approvalId?: string; result?: unknown };
      switch (out.outcome) {
        case 'executed':
          return out.result === undefined || out.result === null ? { status: 204 } : { status: 200, json: out.result };
        case 'pending_approval':
          return { status: 202, json: { status: 'pending_approval', reason: out.reason, ...(out.approvalId === undefined ? {} : { approvalId: out.approvalId }) }, error: `Waiting for approval: ${out.reason ?? ''}` };
        case 'blocked':
          return { status: 403, error: out.reason ?? 'Blocked.' };
        default:
          return { status: res.status === 200 ? 502 : res.status, error: out.reason ?? 'The action failed.' };
      }
    };
    // A GraphQL request: each root field the manifest maps, through the gates; every other one null, with why.
    const graphql = async (bridge: GraphqlBridge, req: GraphqlRequest, open: string): Promise<CallToolResult> => {
      const data: Record<string, unknown> = {};
      const errors: { message: string; path: string[] }[] = [];
      const refuse = (key: string, message: string) => {
        data[key] = null;
        errors.push({ message, path: [key] });
      };
      for (const f of req.fields) {
        if (f.name === '__typename') {
          data[f.key] = req.operation === 'query' ? 'Query' : 'Mutation';
          continue;
        }
        // A field another widget maps is still readable as context, when the manifest lists it there.
        const t = f.target !== undefined && f.target.kind !== 'context' && f.target.widget !== open && f.context !== undefined ? f.context : f.target;
        if (t === undefined) {
          refuse(f.key, `Cordon does not answer ${f.name} inside an agent: the manifest does not map it.`);
          continue;
        }
        if (t.kind === 'context') {
          const r = await context(t.key, t.params, open);
          if (r.error !== undefined) refuse(f.key, r.error);
          else data[f.key] = bridge.shape(req, f, t.unwrap === undefined || !Array.isArray(r.data) ? r.data : asConnection(r.data as Record<string, unknown>[], t.unwrap));
          continue;
        }
        // The open view decides which part of the company's API its page may reach.
        if (t.widget !== open) {
          refuse(f.key, `This widget cannot reach ${f.name}.`);
          continue;
        }
        const w = deps.manifest.widgets[t.widget];
        if (w === undefined) {
          refuse(f.key, 'Unknown widget.');
          continue;
        }
        if (t.kind === 'list') {
          const r = await render(t.widget, t.params);
          if (r.payload === undefined) refuse(f.key, 'Cordon could not render this.');
          else if (r.payload.kind === 'unavailable') refuse(f.key, r.payload.reason);
          else data[f.key] = bridge.shape(req, f, asConnection(r.payload.rows.map((row) => recordOf(w, row)), t.unwrap));
        } else if (t.kind === 'record') {
          // A record this person was shown: in their latest render of the widget, or in a new one.
          const last = deps.cache.latest(owner, t.widget);
          let row = rowIn(last?.payload, t.recordId);
          if (row === undefined) row = rowIn((await render(t.widget, last?.params ?? {})).payload, t.recordId);
          if (row === undefined) refuse(f.key, 'Not shown to you.');
          else data[f.key] = bridge.shape(req, f, recordOf(w, row));
        } else {
          const r = await act(t.widget, t.action, t.recordId, t.input);
          if (r.error !== undefined) refuse(f.key, r.error);
          else data[f.key] = bridge.shape(req, f, r.json ?? null);
        }
      }
      return answer(200, errors.length === 0 ? { data } : { data, errors });
    };
    registerAppTool(server, HTTP_TOOL, {
      title: 'Cordon API bridge (widget apps only)',
      description: 'Used by a company\'s own widget inside the agent to call its API through Cordon. Not for the assistant.',
      inputSchema: z.object({ method: z.string().min(1).max(10), path: z.string().min(1).max(2000), headers: z.record(z.string(), z.string()).optional(), body: z.string().max(100_000).optional(), view: viewArg }),
      _meta: { ui: { visibility: ['app'] } },
    }, async ({ method, path, body, view }: { method: string; path: string; body?: string | undefined; view: string }) => {
      const open = opened(view);
      if (open === undefined) return notOpen();
      if (gql !== undefined && method.toUpperCase() === 'POST' && body !== undefined) {
        const req = gql.read(body);
        if (req !== undefined) return 'error' in req ? answer(400, { errors: [{ message: req.error }] }) : graphql(gql, req, open);
      }
      const t = http?.(method, path, open);
      if (t === undefined) return answer(404, { error: 'Cordon does not answer this call inside an agent: the manifest does not map it.' });
      if (t.kind === 'context') {
        const r = await context(t.key, t.params, open);
        return r.error !== undefined ? answer(r.status, { error: r.error }) : answer(200, r.data);
      }
      // The open view decides which part of the company's API its page may reach.
      if (t.widget !== open) return answer(403, { error: 'This widget cannot reach that part of the API.' });
      const w = deps.manifest.widgets[t.widget];
      if (w === undefined) return answer(404, { error: 'Unknown widget.' });
      if (t.kind === 'list') {
        const r = await render(t.widget, t.params);
        if (r.payload === undefined) return answer(r.status, { error: 'Cordon could not render this.' });
        if (r.payload.kind === 'unavailable') return answer(403, { error: r.payload.reason });
        return answer(200, listBody(w, r.payload));
      }
      if (t.kind === 'record') {
        const row = rowIn(deps.cache.latest(owner, t.widget)?.payload, t.recordId);
        return row === undefined ? answer(404, { error: 'Not shown to you.' }) : answer(200, wrapAt(w.lookup?.record, recordOf(w, row)));
      }
      let input: Record<string, unknown> = {};
      if (body !== undefined && body.trim() !== '') {
        try {
          const parsed: unknown = JSON.parse(body);
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return answer(400, { error: 'The body must be a JSON object.' });
          input = parsed as Record<string, unknown>;
        } catch {
          return answer(400, { error: 'The body must be JSON.' });
        }
      }
      const r = await act(t.widget, t.action, t.recordId, input);
      if (r.status === 202) return answer(202, r.json);
      return r.error !== undefined ? answer(r.status, { error: r.error }) : answer(r.status, r.json);
    });
  }

  const appPart = deps.appPart;
  if (appPart !== undefined) {
    registerAppTool(server, PART_TOOL, {
      title: 'Cordon page parts (widget apps only)',
      description: 'Used by a company\'s own widget inside the agent to load the rest of its page. Not for the assistant.',
      inputSchema: z.object({ file: z.string().regex(/^[\w.~-]{1,120}$/), view: viewArg }),
      _meta: { ui: { visibility: ['app'] } },
    }, async ({ file, view }: { file: string; view: string }) => {
      const open = opened(view);
      if (open === undefined) return notOpen();
      // Only the open widget's own page, and only a part it has: the company's code, which holds no one's data.
      const part = await appPart(open, file);
      if (part === undefined) return { isError: true, content: text(`This page has no part ${file}.`) };
      return { content: text(`Part ${file} of the page.`), structuredContent: { part } };
    });
  }

  return server;
}
