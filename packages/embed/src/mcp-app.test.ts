// The company's own component inside an MCP host: the same headless view, fed through the host bridge.
import { describe, expect, it, vi } from 'vitest';
import type { UiPayload } from '@facet/contract';
import { APP_LAYOUT, createCordonView, createMcpAppClient, layoutFromHost, layoutOf, MCP_APP_TOOLS, type McpAppBridge } from './index';

const payload = (renderId: string, paid: number): UiPayload => ({
  version: 1, renderId, widget: 'invoices', kind: 'table', title: 'Invoices',
  fields: [{ key: 'number', label: 'Invoice', treatment: 'clear', format: 'text', toModel: true }, { key: 'refundable', label: 'Refundable', treatment: 'clear', format: 'currency', toModel: false }],
  rows: [{ id: 'inv_1', values: { number: 'NW-1002', refundable: paid }, actions: [{ id: 'refund', label: 'Refund', capability: `cap-${renderId}`, expiresAt: '2026-12-22T00:00:00Z', inputs: [], notes: [] }] }],
  notices: [],
});

function host() {
  let version = 1;
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const bridge: McpAppBridge = {
    callServerTool: vi.fn(async (req: { name: string; arguments: Record<string, unknown> }) => {
      calls.push(req);
      if (req.name === MCP_APP_TOOLS.payload) return { structuredContent: { payload: payload(String(req.arguments.renderId), 120) } };
      if (req.name === MCP_APP_TOOLS.refresh) return { structuredContent: { payload: payload('r2', 100) } };
      if (req.name === MCP_APP_TOOLS.act) return { structuredContent: { outcome: { outcome: 'executed', reason: 'Done.', rule: 'allow' } } };
      return { structuredContent: { version } };
    }),
  };
  return { bridge, calls, bump: () => { version += 1; } };
}

describe('createMcpAppClient', () => {
  it('waits for the tool result, shows that render, acts through the host and renders again', async () => {
    const { bridge, calls } = host();
    const cordon = createMcpAppClient(bridge, { watchMs: 10 });
    const view = createCordonView(cordon, 'invoices', {}, { live: false });
    const stop = view.subscribe(() => undefined);
    expect(view.get().status).toBe('loading');
    cordon.receive({ renderId: 'r1', widget: 'invoices' }, { 'cordon/view': 'k1' });
    await vi.waitFor(() => expect(view.get().status).toBe('ready'));
    // Every call carries the open view's key from the result's _meta; Cordon refuses the call without it.
    expect(calls[0]).toEqual({ name: MCP_APP_TOOLS.payload, arguments: { renderId: 'r1', view: 'k1' } });
    expect(await view.act('inv_1', 'refund', { amount: 20 })).toMatchObject({ outcome: 'executed' });
    expect(calls.find((c) => c.name === MCP_APP_TOOLS.act)).toEqual({ name: MCP_APP_TOOLS.act, arguments: { capability: 'cap-r1', input: { amount: 20 }, view: 'k1' } });
    const after = view.get();
    expect(after.status === 'ready' && after.rows[0]?.values.refundable).toBe(100);
    expect(calls.at(-1)).toEqual({ name: MCP_APP_TOOLS.refresh, arguments: { renderId: 'r1', view: 'k1' } });
    stop();
  });

  it('renders again when the company\'s flags or policy change', async () => {
    const { bridge, calls, bump } = host();
    const cordon = createMcpAppClient(bridge, { watchMs: 10 });
    cordon.receive({ renderId: 'r1' }, { 'cordon/view': 'k1' });
    const view = createCordonView(cordon, 'invoices');
    const stop = view.subscribe(() => undefined);
    await vi.waitFor(() => expect(view.get().status).toBe('ready'));
    await vi.waitFor(() => expect(calls.some((c) => c.name === MCP_APP_TOOLS.version && c.arguments.view === 'k1')).toBe(true));
    bump();
    await vi.waitFor(() => expect(calls.some((c) => c.name === MCP_APP_TOOLS.refresh)).toBe(true));
    stop();
  });

  it('listens to an App itself and keeps the page\'s own handlers', async () => {
    const { bridge, calls } = host();
    const seen: unknown[] = [];
    const app = Object.assign(bridge, {
      ontoolresult: (r: unknown) => seen.push(r) as unknown,
      onhostcontextchanged: undefined as unknown,
      getHostContext: () => ({ containerDimensions: { maxWidth: 720 }, theme: 'dark', platform: 'desktop' }),
    });
    const cordon = createMcpAppClient(app, { watchMs: 60_000 });
    const view = createCordonView(cordon, 'invoices', {}, { live: false });
    const stop = view.subscribe(() => undefined);
    (app.ontoolresult as (r: unknown) => void)({ structuredContent: { renderId: 'r9' }, _meta: { 'cordon/view': 'k9' } });
    await vi.waitFor(() => expect(view.get().status).toBe('ready'));
    expect(calls[0]).toEqual({ name: MCP_APP_TOOLS.payload, arguments: { renderId: 'r9', view: 'k9' } });
    expect(seen).toHaveLength(1);
    expect(cordon.layout()).toMatchObject({ surface: 'agent', width: 720, compact: false, theme: 'dark' });
    const layouts: unknown[] = [];
    cordon.onLayout((l) => layouts.push(l));
    (app.onhostcontextchanged as (c: unknown) => void)({ containerDimensions: { width: 360 }, platform: 'mobile' });
    expect(layouts).toEqual([expect.objectContaining({ width: 360, compact: true, touch: true, theme: 'dark' })]);
    stop();
  });
});

describe('layout', () => {
  it('reads the host context, and is the app layout outside an agent', () => {
    expect(layoutFromHost({ containerDimensions: { width: 600 } })).toMatchObject({ surface: 'agent', compact: true });
    expect(layoutFromHost({ containerDimensions: { maxWidth: 900 } }, 700)).toMatchObject({ width: 700, compact: false });
    expect(layoutFromHost(undefined)).toMatchObject({ surface: 'agent', width: undefined, compact: false });
    expect(layoutOf({})).toBe(APP_LAYOUT);
  });
});
