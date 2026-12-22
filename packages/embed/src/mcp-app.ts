// The company's own component inside an AI assistant. An MCP host (Claude and others) shows a Cordon
// tool's result as an MCP App: a sandboxed page with no network that talks only to Cordon's MCP server,
// through the host. This client gives that page the same CordonClient the company's app uses, so the same
// component (the same AlertsTable, the same useCordonView) runs in both places. Every render and action
// still goes through Cordon's Render and Action Gates with the person's own sign-in.
import type { ActionOutcome, UiPayload } from '@facet/contract';
import type { CordonClient, RenderOutcome } from './client';
import { layoutFromHost, type CordonLayout, type CordonLayoutSource } from './layout';

/** Tool names of Cordon's MCP server that only widget apps may call. */
export const MCP_APP_TOOLS = { payload: 'facet_payload', refresh: 'facet_refresh', act: 'facet_act', version: 'facet_version' } as const;
/** Where the widget tool's result carries the open view's key: `_meta`, which the host gives the page and not the model. */
export const MCP_APP_VIEW_META = 'cordon/view';

/** The part of the MCP Apps bridge (`App` from @modelcontextprotocol/ext-apps) this client uses. */
export interface McpAppBridge {
  callServerTool(req: { name: string; arguments: Record<string, unknown> }): Promise<{ isError?: boolean | undefined; structuredContent?: unknown }>;
  /** The host's frame size, theme and platform. */
  getHostContext?(): unknown;
  /** When present (as on `App`), the client listens to these itself; any handler already set still runs. */
  ontoolresult?: unknown;
  onhostcontextchanged?: unknown;
}

export interface McpAppClient extends CordonClient, CordonLayoutSource {
  /** A tool result from the host (its structuredContent and _meta). Called for you when the bridge is an `App`; call it yourself for other hosts. */
  receive(structuredContent: unknown, meta?: unknown): void;
  /** A host context change. Called for you when the bridge is an `App`. */
  receiveHost(ctx: unknown): void;
}

type Handler = (params: unknown) => void;
/** Adds our handler to an `App` event setter without dropping the one the page set. */
function listen(bridge: McpAppBridge, key: 'ontoolresult' | 'onhostcontextchanged', fn: Handler): void {
  if (!(key in bridge)) return;
  const target = bridge as unknown as Record<string, Handler | undefined>;
  const before = target[key];
  target[key] = (params) => {
    fn(params);
    if (typeof before === 'function') before(params);
  };
}

export function createMcpAppClient(bridge: McpAppBridge, opts: { watchMs?: number } = {}): McpAppClient {
  let hostCtx: Record<string, unknown> = {};
  const frameWidth = () => (typeof globalThis.innerWidth === 'number' ? globalThis.innerWidth : undefined);
  let layout: CordonLayout = layoutFromHost(hostCtx, frameWidth());
  const layoutFns = new Set<(l: CordonLayout) => void>();
  const relayout = () => {
    const next = layoutFromHost(hostCtx, frameWidth());
    if (JSON.stringify(next) === JSON.stringify(layout)) return;
    layout = next;
    for (const fn of [...layoutFns]) fn(layout);
  };
  // The host gives its context when the page connects; read it again whenever something arrives.
  const syncHost = () => {
    const ctx = bridge.getHostContext?.();
    if (ctx !== null && typeof ctx === 'object') hostCtx = { ...hostCtx, ...(ctx as Record<string, unknown>) };
    relayout();
  };
  let renderId: string | undefined;
  // The open view's key: Cordon refuses widget-only calls without it, so a model calling them directly cannot.
  let view: string | undefined;
  let delivered = false;
  let waiters: ((id: string) => void)[] = [];
  const changed = new Set<(reason: string) => void>();
  const current = () => (renderId === undefined ? new Promise<string>((resolve) => waiters.push(resolve)) : Promise.resolve(renderId));
  const payloadOf = (r: { isError?: boolean | undefined; structuredContent?: unknown } | undefined) => (r === undefined || r.isError === true ? undefined : (r.structuredContent as { payload?: UiPayload } | undefined)?.payload);

  const client: McpAppClient = {
    layout: () => layout,
    onLayout(fn) {
      layoutFns.add(fn);
      return () => layoutFns.delete(fn);
    },
    receiveHost(ctx) {
      if (ctx === null || typeof ctx !== 'object') return;
      hostCtx = { ...hostCtx, ...(ctx as Record<string, unknown>) };
      relayout();
    },
    receive(structuredContent, meta) {
      syncHost();
      const key = (meta as Record<string, unknown> | undefined)?.[MCP_APP_VIEW_META];
      if (typeof key === 'string' && key !== '') view = key;
      const id = (structuredContent as { renderId?: unknown } | undefined)?.renderId;
      if (typeof id !== 'string' || id === '') return;
      const fresh = renderId !== undefined && id !== renderId;
      renderId = id;
      delivered = false;
      for (const w of waiters) w(id);
      waiters = [];
      if (fresh) for (const fn of [...changed]) fn('result');
    },
    // The tool call the assistant made decides the widget and its filters; the page only asks for the
    // screen that call rendered, then renders that same request again after an action or a change.
    async render(): Promise<RenderOutcome> {
      const id = await current();
      syncHost();
      const first = !delivered;
      delivered = true;
      const r = await bridge.callServerTool({ name: first ? MCP_APP_TOOLS.payload : MCP_APP_TOOLS.refresh, arguments: { renderId: id, view } }).catch(() => undefined);
      const p = payloadOf(r);
      if (p === undefined) return { ok: false, status: 410, reason: 'This view expired. Ask again.' };
      renderId = p.renderId;
      return { ok: true, payload: p };
    },
    async act(capability, input) {
      const r = await bridge.callServerTool({ name: MCP_APP_TOOLS.act, arguments: { capability, input, view } }).catch(() => undefined);
      const out = (r?.structuredContent as { outcome?: ActionOutcome } | undefined)?.outcome;
      return out ?? { outcome: 'failed', reason: 'No answer from Cordon.', rule: 'mcp:no-answer' };
    },
    watch(onChange, wopts = {}) {
      changed.add(onChange);
      let seen: number | undefined;
      let stopped = false;
      const tick = async () => {
        if (view === undefined) return;
        const r = await bridge.callServerTool({ name: MCP_APP_TOOLS.version, arguments: { view } }).catch(() => undefined);
        const v = (r?.structuredContent as { version?: unknown } | undefined)?.version;
        if (stopped || typeof v !== 'number') return;
        if (seen !== undefined && v !== seen) onChange('change');
        seen = v;
      };
      void tick();
      const t = setInterval(() => void tick(), wopts.retryMs ?? opts.watchMs ?? 3000);
      return () => {
        stopped = true;
        clearInterval(t);
        changed.delete(onChange);
      };
    },
  };
  listen(bridge, 'ontoolresult', (r) => {
    const res = r as { structuredContent?: unknown; _meta?: unknown } | undefined;
    client.receive(res?.structuredContent, res?._meta);
  });
  listen(bridge, 'onhostcontextchanged', (ctx) => client.receiveHost(ctx));
  if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('resize', relayout);
  return client;
}
