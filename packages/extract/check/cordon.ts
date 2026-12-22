// The real Cordon behind the browser check: Watchpost's drafted manifest (permissions renamed to ones the
// demo's people hold), the proxy with its Render and Action Gates, and Cordon's MCP server with facet_http.
// The lifted widget's calls go through all of it, as Sam from Northwind (support), so the check sees what
// the gates let through, not what a stand-in chose to return.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockFlags, DEMO_FLAGS, opsFromOpenApi } from '@facet/adapters';
import { loadManifest } from '@facet/manifest';
import { HTTP_TOOL, PayloadCache, buildServer, httpProxyClient, httpTargets } from '@facet/mcp-apps';
import { connectTestClient, injectFetch } from '@facet/mcp-apps/testing';
import { buildProxy, createDemoStack } from '@facet/proxy';
import type { HostedRequest, OpenResult } from '../src/host';
import type { CordonResponse } from '../src/runtime';

const wp = (p: string) => readFileSync(fileURLToPath(new URL(`../../../apps/watchpost/${p}`, import.meta.url)), 'utf8');

export interface Alert {
  id: string;
  title: string;
  severity: string;
  status: string;
  internal_note: string;
}

/** Watchpost's API as a backend: one team's alerts, with a note Cordon must keep from support staff. */
export function watchpostBackend(alerts: Alert[] = [
  { id: 'a1', title: 'Disk almost full', severity: 'high', status: 'open', internal_note: 'Customer is on a legacy plan' },
  { id: 'a2', title: 'Slow checkout', severity: 'low', status: 'open', internal_note: 'Escalated by sales' },
]) {
  return {
    alerts,
    read: async (op: string, params: Readonly<Record<string, string>>) => {
      if (op === 'listTeamAlerts') return params.teamId === 'northwind' ? { data: alerts } : { data: [] };
      return alerts.find((a) => a.id === params.id);
    },
    execute: async (_op: string, input: Readonly<Record<string, unknown>>) => {
      const a = alerts.find((x) => x.id === input.id);
      if (a !== undefined) a.status = 'acknowledged';
      return { ok: true, status: 204, body: undefined };
    },
  };
}

/**
 * Watchpost behind Cordon, in one process: its drafted manifest (permissions renamed to ones the demo's
 * people hold), the proxy with its Render and Action Gates over the given backend, and what Cordon's MCP
 * server needs to answer the lifted widget's calls.
 */
export async function watchpostStack(backend: ReturnType<typeof watchpostBackend> = watchpostBackend()) {
  const openapiText = wp('openapi.yaml');
  const manifestText = wp('cordon/manifest.yaml').replace('alerts:read', 'invoices:read').replace('alerts:acknowledge_alert', 'refunds:create');
  const manifest = loadManifest(manifestText);
  const { engine, demo } = await createDemoStack({ manifestText, openapiText, backend, flags: { adapter: createMockFlags(DEMO_FLAGS), write: async () => undefined } });
  const proxy = await buildProxy({ engine, demo });
  const tokenFor = async (userId: string) => ((await proxy.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;
  return { manifest, proxy, backend, tokenFor, proxyClient: httpProxyClient('http://proxy.internal', injectFetch(proxy)), http: httpTargets(opsFromOpenApi(openapiText), manifest) };
}

export async function watchpostCordon(userId = 'sam@northwind') {
  const { manifest, proxy, backend, tokenFor, proxyClient, http } = await watchpostStack();
  const mcp = buildServer({}, { deps: { manifest, proxy: proxyClient, cache: new PayloadCache(), appHtml: () => '', http }, allowedOrigins: [] });
  const token = await tokenFor(userId);
  const client = await connectTestClient(mcp, token);
  const seen: string[] = [];
  // The assistant calls the widget's tool, as in Claude; the result's _meta carries the open view's key.
  const open = async (): Promise<OpenResult> => (await client.callTool({ name: 'alerts', arguments: { teamId: 'northwind' } })) as OpenResult;
  const answer = async (req: HostedRequest): Promise<CordonResponse> => {
    seen.push(`${req.method} ${req.path}`);
    const res = await client.callTool({ name: HTTP_TOOL, arguments: { method: req.method, path: req.path, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }), ...(req.view === undefined ? {} : { view: req.view }) } });
    const sc = res.structuredContent as { status: number; headers?: Record<string, string>; body?: string } | undefined;
    if (res.isError === true || sc === undefined) return { status: 403, headers: {}, body: JSON.stringify({ error: (res.content as { text?: string }[] | undefined)?.[0]?.text ?? 'Refused' }) };
    return { status: sc.status, headers: sc.headers ?? {}, body: sc.body };
  };
  // What a model gets if it calls the bridge itself, without the key only the widget's page received.
  const asModel = async (path: string) => client.callTool({ name: HTTP_TOOL, arguments: { method: 'GET', path } });
  return { answer, open, asModel, seen, backend, close: async () => { await client.close(); await mcp.close(); await proxy.close(); } };
}
