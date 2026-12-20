// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { PLACEHOLDER_GATEWAY, filtersFrom, placeholderSession, readConfig, toolFetch, type ToolCaller } from './bridge';

const caller = (structuredContent: unknown, isError = false) => {
  const callServerTool = vi.fn<ToolCaller['callServerTool']>(async () => ({ isError, structuredContent }));
  return { app: { callServerTool }, callServerTool };
};

describe('element app bridge', () => {
  it('turns gateway fetches into facet_gateway tool calls, keeping the pin', async () => {
    const { app, callServerTool } = caller({ status: 202, body: { decision: 'approval' } });
    const res = await toolFetch(app)(`${PLACEHOLDER_GATEWAY}/v1/actions`, {
      method: 'POST',
      headers: { authorization: 'Bearer held-by-the-mcp-server', 'facet-element-version': '1.0.0', 'content-type': 'application/json' },
      body: JSON.stringify({ upstream: 'halvard', operationId: 'isolateHost', params: { id: 'h1' } }),
    });
    expect(callServerTool).toHaveBeenCalledWith({
      name: 'facet_gateway',
      arguments: { method: 'POST', path: '/v1/actions', body: { upstream: 'halvard', operationId: 'isolateHost', params: { id: 'h1' } }, pin: '1.0.0' },
    });
    // The placeholder token is never forwarded.
    expect(JSON.stringify(callServerTool.mock.calls)).not.toContain('held-by');
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ decision: 'approval' });
  });

  it('keeps the query and fails closed on malformed answers', async () => {
    const { app, callServerTool } = caller(undefined, true);
    const res = await toolFetch(app)(`${PLACEHOLDER_GATEWAY}/v1/upstreams/halvard/alerts?severity=critical&limit=100`);
    expect(callServerTool.mock.calls[0]?.[0].arguments).toEqual({ method: 'GET', path: '/v1/upstreams/halvard/alerts?severity=critical&limit=100' });
    expect(res.status).toBe(502);
  });

  it('has no network of its own', async () => {
    const { app } = caller({ status: 200 });
    await expect(toolFetch(app)('https://example.test/v1/approvals')).rejects.toThrow(/no network/);
    await expect(toolFetch(app)(`${PLACEHOLDER_GATEWAY}/v1/approvals`, { method: 'DELETE' })).rejects.toThrow();
  });

  it('gives the element core a session with no credential in it', async () => {
    const s = await placeholderSession();
    expect(s.gateway).toBe(PLACEHOLDER_GATEWAY);
    expect(s.token).not.toMatch(/^eyJ/);
  });

  it('reads the embedded config and takes only this element\'s filters', () => {
    const tag = document.createElement('script');
    tag.type = 'application/json';
    tag.id = 'facet-element-config';
    tag.textContent = '{"element":"halvard.alerts","title":"Alerts","pin":"1.0.0","filters":["severity"]}';
    document.head.replaceChildren(tag);
    const cfg = readConfig(document)!;
    expect(cfg).toEqual({ element: 'halvard.alerts', title: 'Alerts', pin: '1.0.0', filters: ['severity'] });
    expect(filtersFrom(cfg, { filters: { severity: 'critical', status: 'open', x: 1 } })).toEqual({ severity: 'critical' });
    expect(filtersFrom(cfg, undefined)).toEqual({});
    tag.textContent = '{bad';
    expect(readConfig(document)).toBeUndefined();
  });
});
