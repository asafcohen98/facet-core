// MCP Apps adapter. Each manifest widget becomes an app tool with a `ui://facet/<widget>` resource. The
// model-facing tool result carries only the model view (`toModel` fields, no capabilities); the full
// redacted payload goes to the app through an app-only tool, keyed by the render, for the same person.
// Every render and action goes through the proxy with the person's own token, so the two gates and the
// audit log apply exactly as on the web (surface `mcp`). The app itself has no network.
import { createHash } from 'node:crypto';
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { modelView, type UiPayload } from '@facet/contract';
import type { Manifest } from '@facet/manifest';

export const SERVER_INFO = { name: 'cordon', version: '0.7.0' } as const;
export const PAYLOAD_TOOL = 'facet_payload';
export const ACT_TOOL = 'facet_act';
export const VERSION_TOOL = 'facet_version';
export const REFRESH_TOOL = 'facet_refresh';

/** The app has no network: everything goes through the host's postMessage bridge. */
export const APP_UI_META = { csp: { connectDomains: [] as string[], resourceDomains: [] as string[] }, prefersBorder: true } as const;

export interface ProxyClient {
  call(token: string, path: '/v1/render' | '/v1/actions', body: unknown): Promise<{ status: number; body: unknown }>;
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
  constructor(private readonly clock: () => number = Date.now) {}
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
}

const text = (t: string): CallToolResult['content'] => [{ type: 'text', text: t }];
const ownerOf = (token: string) => createHash('sha256').update(token).digest('hex');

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
      };
    });
    registerAppResource(server, `${w.title} widget`, uri, { description: `The ${w.title} widget`, mimeType: RESOURCE_MIME_TYPE, _meta: { ui: APP_UI_META } }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await deps.appHtml(id), _meta: { ui: APP_UI_META } }],
    }));
  }

  // App-only tools: hosts must not offer them to the model. Even if one did, they only return a payload
  // already rendered for this person, or pass a capability to the Action Gate, which re-checks everything.
  registerAppTool(server, PAYLOAD_TOOL, {
    title: 'Cordon payload (widget apps only)',
    description: 'Used by Cordon widget apps. Not for the assistant.',
    inputSchema: z.object({ renderId: z.string().min(1).max(64) }),
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ renderId }: { renderId: string }) => {
    const payload = deps.cache.take(owner, renderId);
    return payload === undefined
      ? { isError: true, content: text('This view expired; ask again.') }
      : { content: text('Payload delivered to the widget.'), structuredContent: { payload } };
  });

  registerAppTool(server, VERSION_TOOL, {
    title: 'Cordon change counter (widget apps only)',
    description: 'Used by Cordon widget apps to notice that flags, policy or the manifest changed. Not for the assistant.',
    inputSchema: z.object({}),
    _meta: { ui: { visibility: ['app'] } },
  }, async () => {
    const res = await deps.proxy.get(token, '/v1/changes');
    const version = (res.body as { version?: unknown }).version;
    return res.status === 200 && typeof version === 'number' ? { content: text('ok'), structuredContent: { version } } : { isError: true, content: text('No change counter.') };
  });

  registerAppTool(server, REFRESH_TOOL, {
    title: 'Cordon refresh (widget apps only)',
    description: 'Used by Cordon widget apps to render an open widget again after a change. Not for the assistant.',
    inputSchema: z.object({ renderId: z.string().min(1).max(64) }),
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ renderId }: { renderId: string }) => {
    const req = deps.cache.request(owner, renderId);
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
    inputSchema: z.object({ capability: z.string().min(1).max(4096), input: z.record(z.string(), z.unknown()) }),
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ capability, input }: { capability: string; input: Record<string, unknown> }) => {
    const res = await deps.proxy.call(token, '/v1/actions', { capability, input });
    const out = res.body as { outcome?: string; reason?: string };
    return { content: text(`Action ${out.outcome ?? 'failed'}: ${out.reason ?? ''}`), structuredContent: { outcome: res.body } };
  });

  return server;
}
