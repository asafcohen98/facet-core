// One MCP server per request (or per stdio connection) for one authenticated person. Each element is
// a tool whose UI is a `ui://facet/<element>` resource: the element core and the vendor's components
// in a single HTML document, with no network access of its own (empty connectDomains). The app reaches
// the gateway only through `facet_gateway`, an app-only tool that this server forwards with the
// person's element session.
//
// What the model sees (principle 5): the element's manifest text and, after a call, the render decision
// and the filters it chose. Record text never enters the model's context, because records can quote
// attacker-controlled content and the assistant can call tools. Actions run only when the person clicks
// them inside the element, under the same gateway policy as on the web (deny by default, approvals).
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { APPROVALS_ELEMENT, cleanFilters, type Catalog, type ElementTool, type ToolFilter } from './catalog';
import { GatewayError, type FacetGateway, type Identity } from './gateway';

export const SERVER_INFO = { name: 'facet', version: '0.6.0' } as const;
export const GATEWAY_TOOL = 'facet_gateway';

export interface FacetMcpDeps {
  readonly catalog: Catalog;
  readonly gateway: Pick<FacetGateway, 'call'>;
  /** The element app's HTML for one tool. */
  readonly appHtml: (tool: ElementTool) => string;
}

/** The app has no network: everything goes through the host's postMessage bridge. */
export const APP_UI_META = {
  csp: { connectDomains: [] as string[], resourceDomains: [] as string[] },
  prefersBorder: true,
} as const;

function filterSchema(f: ToolFilter): z.ZodType {
  const described = (s: z.ZodType) => s.describe([f.label, f.description].filter(Boolean).join(': '));
  if (f.enum !== undefined && f.enum.length > 0) return described(z.enum(f.enum as [string, ...string[]])).optional();
  if (f.type === 'boolean') return described(z.boolean()).optional();
  if (f.type === 'integer' || f.type === 'number') {
    let n = f.type === 'integer' ? z.number().int() : z.number();
    if (f.minimum !== undefined) n = n.min(f.minimum);
    if (f.maximum !== undefined) n = n.max(f.maximum);
    return described(n).optional();
  }
  return described(z.string().max(200)).optional();
}

export function inputSchemaOf(tool: ElementTool): z.ZodObject {
  return z.object(Object.fromEntries(tool.filters.map((f) => [f.name, filterSchema(f)])));
}

const text = (t: string): CallToolResult['content'] => [{ type: 'text', text: t }];

const describeFilters = (fs: Readonly<Record<string, string>>) => {
  const e = Object.entries(fs);
  return e.length === 0 ? 'no filters' : `filters: ${e.map(([k, v]) => `${k} = ${v}`).join(', ')}`;
};

/** The model-facing answer to an element tool. Policy text from the manifest, never record text. */
export async function showElement(deps: Pick<FacetMcpDeps, 'gateway'>, who: Identity, tool: ElementTool, args: unknown): Promise<CallToolResult> {
  const filters = cleanFilters(tool, args);
  if (tool.element === APPROVALS_ELEMENT) {
    return { content: text('Showing the approvals queue to the person.'), structuredContent: { element: tool.element, decision: 'allow', filters } };
  }
  let res;
  try {
    res = await deps.gateway.call(who, { method: 'GET', path: `/v1/elements/${encodeURIComponent(tool.element)}`, ...(tool.pin === undefined ? {} : { pin: tool.pin }) });
  } catch (e) {
    const msg = e instanceof GatewayError ? e.message : 'Facet could not reach its gateway.';
    return { isError: true, content: text(msg), structuredContent: { element: tool.element, decision: 'error', filters } };
  }
  const d = (res.body ?? {}) as { decision?: unknown; reason?: unknown };
  if (res.status !== 200 || d.decision === 'deny') {
    // The reason is the vendor's policy text from the approved manifest (or a fixed gateway message).
    const reason = typeof d.reason === 'string' ? d.reason : `The gateway answered ${String(res.status)}.`;
    return { content: text(`${tool.title} is not available here. ${reason}`), structuredContent: { element: tool.element, decision: 'deny', filters } };
  }
  const decision = d.decision === 'mask' ? 'mask' : 'allow';
  const masked = decision === 'mask' ? ' Some fields are masked for this person.' : '';
  return {
    content: text(`Showing the ${tool.title} element to the person (${describeFilters(filters)}).${masked} The records are shown in the element only and are not part of this result.`),
    structuredContent: { element: tool.element, decision, filters },
  };
}

export function createFacetMcpServer(deps: FacetMcpDeps, who: Identity): McpServer {
  const server = new McpServer(SERVER_INFO, {
    capabilities: { tools: {}, resources: {} },
    instructions:
      'Facet elements show a security vendor\'s data to the signed-in person, inside the conversation, under the vendor\'s policies. '
      + 'Call an element tool to show it; you receive only the decision and filters, never the records. '
      + 'Actions (for example isolating a host) are buttons inside the element; tell the person what each one does before they click it.',
  });

  for (const tool of deps.catalog.tools) {
    registerAppTool(
      server,
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: inputSchemaOf(tool),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { ui: { resourceUri: tool.resourceUri } },
      },
      async (args: unknown) => showElement(deps, who, tool, args),
    );
    registerAppResource(
      server,
      `${tool.title} element`,
      tool.resourceUri,
      { description: tool.resourceDescription, mimeType: RESOURCE_MIME_TYPE, _meta: { ui: APP_UI_META } },
      async () => ({
        contents: [{ uri: tool.resourceUri, mimeType: RESOURCE_MIME_TYPE, text: deps.appHtml(tool), _meta: { ui: APP_UI_META } }],
      }),
    );
  }

  // App-only: hosts must not list it to the model and must refuse it from anything but the app.
  // Even if one did, it only forwards the allowlisted calls the element itself makes, under the
  // person's own session and the gateway's policy.
  registerAppTool(
    server,
    GATEWAY_TOOL,
    {
      title: 'Facet gateway (element apps only)',
      description: 'Used by Facet element apps to reach the Facet gateway. Not for the assistant.',
      inputSchema: z.object({
        method: z.enum(['GET', 'POST']),
        path: z.string().min(1).max(2048),
        body: z.record(z.string(), z.unknown()).optional(),
        pin: z.string().max(32).optional(),
      }),
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args: { method: 'GET' | 'POST'; path: string; body?: Record<string, unknown> | undefined; pin?: string | undefined }) => {
      try {
        const r = await deps.gateway.call(who, {
          method: args.method,
          path: args.path,
          ...(args.body === undefined ? {} : { body: args.body }),
          ...(args.pin === undefined ? {} : { pin: args.pin }),
        });
        return { content: text(`The gateway answered ${String(r.status)}.`), structuredContent: { status: r.status, ...(r.body === undefined ? {} : { body: r.body }) } };
      } catch (e) {
        const status = e instanceof GatewayError ? e.status : 502;
        const code = e instanceof GatewayError ? e.code : 'gateway_unreachable';
        return { isError: true, content: text(`The gateway call failed (${code}).`), structuredContent: { status, body: { error: code } } };
      }
    },
  );

  return server;
}
