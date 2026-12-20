import { buildServer as buildGateway } from '@facet/gateway';
import { TEST_IDS, TEST_VENDOR_KEY, createTestGateway, type TestGateway } from '@facet/gateway/testing';
import { getToolUiResourceUri, isToolVisibilityAppOnly } from '@modelcontextprotocol/ext-apps/app-bridge';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { elementsOf } from './catalog';
import { FacetGateway, type Identity } from './gateway';
import { tokenAuthenticator } from './identity';
import { CONFIG_SLOT, appHtmlFor, loadCatalog } from './load';
import { GATEWAY_TOOL } from './mcp';
import { buildServer } from './server';
import { injectFetch } from './testing';
import { REPO_ROOT } from './config';

const ANALYST = 'fct_mcp_test_analyst_0123456789';
const LEAD = 'fct_mcp_test_lead_0123456789abc';
const BOREALIS = 'fct_mcp_test_borealis_012345678';
const USERS: Record<string, Identity> = {
  [ANALYST]: { tenantId: TEST_IDS.acme, userId: 'ana', role: 'analyst' },
  [LEAD]: { tenantId: TEST_IDS.acme, userId: 'sam', role: 'soc-lead' },
  [BOREALIS]: { tenantId: TEST_IDS.borealis, userId: 'bo', role: 'soc-lead' },
};
const HOST_ORIGIN = 'http://host.test';

let gw: TestGateway;
let gateway: FastifyInstance;
let mcp: FastifyInstance;

beforeAll(async () => {
  gw = await createTestGateway();
  gateway = buildGateway(gw.deps);
  await gateway.ready();
  const catalog = loadCatalog(REPO_ROOT, ['halvard']);
  mcp = buildServer({}, {
    deps: {
      catalog,
      gateway: new FacetGateway({ url: 'http://gateway.test', vendorKey: TEST_VENDOR_KEY, elements: elementsOf(catalog), fetch: injectFetch(gateway) }),
      appHtml: appHtmlFor(`<!doctype html><html><head>${CONFIG_SLOT}</head><body><div id="root"></div></body></html>`),
    },
    authenticate: tokenAuthenticator(USERS),
    allowedOrigins: [HOST_ORIGIN],
  });
  await mcp.ready();
});
afterAll(async () => {
  await mcp.close();
  await gateway.close();
});

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'test-host', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://mcp.test/mcp'), {
    fetch: injectFetch(mcp),
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  return client;
}

type ToolResult = { content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as ToolResult;
const auditOf = async (tenant: string) => gw.store.listAudit(tenant, { limit: 1000 });
const gatewayCall = async (c: Client, args: Record<string, unknown>) => (await call(c, GATEWAY_TOOL, args)).structuredContent as { status: number; body?: unknown };

describe('MCP endpoint over HTTP', () => {
  it('refuses requests without a known bearer token', async () => {
    const res = await mcp.inject({ method: 'POST', url: '/mcp', headers: { 'content-type': 'application/json' }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer /);
    const bad = await mcp.inject({ method: 'POST', url: '/mcp', headers: { authorization: 'Bearer nope', 'content-type': 'application/json' }, payload: {} });
    expect(bad.statusCode).toBe(401);
  });

  it('refuses browsers from origins it does not know, and answers allowed ones with CORS', async () => {
    const res = await mcp.inject({ method: 'POST', url: '/mcp', headers: { origin: 'http://evil.test', authorization: `Bearer ${ANALYST}`, 'content-type': 'application/json' }, payload: {} });
    expect(res.statusCode).toBe(403);
    const pre = await mcp.inject({ method: 'OPTIONS', url: '/mcp', headers: { origin: HOST_ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe(HOST_ORIGIN);
    const evil = await mcp.inject({ method: 'OPTIONS', url: '/mcp', headers: { origin: 'http://evil.test', 'access-control-request-method': 'POST' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('element tools', () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(ANALYST);
  });
  afterAll(() => client.close());

  it('lists one tool per element allowed in assistants, each with a ui:// app, plus the app-only gateway tool', async () => {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual(['facet_approvals', GATEWAY_TOOL, 'halvard_alerts', 'halvard_hosts', 'halvard_vulnerabilities']);
    // People data is not shown inside AI assistants (the users manifest's surface rule).
    expect(byName.halvard_users).toBeUndefined();
    expect(getToolUiResourceUri(byName.halvard_alerts!)).toBe('ui://facet/halvard.alerts');
    expect(isToolVisibilityAppOnly(byName[GATEWAY_TOOL]!)).toBe(true);
    expect(isToolVisibilityAppOnly(byName.halvard_alerts!)).toBe(false);
    const props = (byName.halvard_alerts!.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(Object.keys(props).sort()).toEqual(['hostname', 'severity', 'status']);
    expect(props.severity!.enum).toContain('critical');
  });

  it('describes elements from their approved manifests: purpose, side effects, reversibility, policy', async () => {
    const hosts = (await client.listTools()).tools.find((t) => t.name === 'halvard_hosts')!;
    expect(hosts.description).toContain('See every device running the Halvard agent');
    expect(hosts.description).toContain('"Isolate host"');
    expect(hosts.description).toContain('All inbound and outbound traffic is blocked except the connection to the Halvard cloud.');
    expect(hosts.description).toContain('Reversible with "Release host"');
    expect(hosts.description).toContain('needs approval by soc-lead');
    expect(hosts.annotations?.readOnlyHint).toBe(true);
  });

  it('serves each app as a closed MCP App resource with its element configuration', async () => {
    const { contents } = await client.readResource({ uri: 'ui://facet/halvard.alerts' });
    const c = contents[0] as { mimeType?: string; text?: string; _meta?: { ui?: { csp?: { connectDomains?: string[] } } } };
    expect(c.mimeType).toBe(RESOURCE_MIME_TYPE);
    expect(c._meta?.ui?.csp?.connectDomains).toEqual([]);
    const cfg = JSON.parse(/<script type="application\/json" id="facet-element-config">(.*?)<\/script>/.exec(c.text ?? '')![1]!) as Record<string, unknown>;
    expect(cfg).toEqual({ element: 'halvard.alerts', title: 'Alerts', pin: '1.0.0', component: 'AlertFeed', filters: ['severity', 'status', 'hostname'] });
  });

  it('answers the model with the decision and accepted filters only, never record text (principle 5)', async () => {
    const r = await call(client, 'halvard_hosts', {});
    expect(r.isError).toBeFalsy();
    expect(r.content?.[0]?.text).toMatch(/^Showing the Hosts element to the person \(no filters\)\./);
    expect(r.structuredContent).toEqual({ element: 'halvard.hosts', decision: 'allow', filters: {} });
    expect(JSON.stringify(r)).not.toMatch(/acme-ws-0142|dana\.levi/);

    const alerts = await call(client, 'halvard_alerts', { severity: 'critical' });
    expect(alerts.structuredContent).toEqual({ element: 'halvard.alerts', decision: 'allow', filters: { severity: 'critical' } });
    expect(alerts.content?.[0]?.text).toContain('filters: severity = critical');
  });

  it('rejects filters outside the spec (unknown values never reach the gateway)', async () => {
    const r = await call(client, 'halvard_alerts', { severity: 'apocalyptic' });
    expect(r.isError).toBe(true);
  });

  it('forwards the app\'s gateway calls with a session it never sees, on the mcp surface', async () => {
    const list = await gatewayCall(client, { method: 'GET', path: '/v1/upstreams/halvard/hosts?limit=10' });
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain('acme-ws-0142');
    expect(JSON.stringify(list)).not.toMatch(/eyJ[A-Za-z0-9_-]+\./); // no JWT comes back

    const sessions = (await auditOf(TEST_IDS.acme)).filter((e) => e.action === 'session.issued');
    expect(sessions.at(-1)?.target).toMatchObject({ userId: 'ana', role: 'analyst', surface: 'mcp' });
    expect(sessions.at(-1)?.target).not.toHaveProperty('elements', expect.arrayContaining(['halvard.users']));
  });

  it('refuses gateway calls an element never makes', async () => {
    for (const path of ['/v1/audit', '/v1/sessions', '/v1/export/halvard/hosts', '/v1/upstreams/halvard/../../v1/audit', '/v1/upstreams/halvard/%2e%2e/audit', '/v1/session']) {
      const r = await call(client, GATEWAY_TOOL, { method: 'GET', path });
      expect(r.isError, path).toBe(true);
      expect(r.structuredContent, path).toEqual({ status: 403, body: { error: 'not_allowed' } });
    }
    const post = await call(client, GATEWAY_TOOL, { method: 'POST', path: '/v1/sessions', body: {} });
    expect(post.isError).toBe(true);
  });

  it('an isolate request from the assistant waits for approval and lands in the same audit log, marked mcp', async () => {
    const r = await gatewayCall(client, { method: 'POST', path: '/v1/actions', body: { upstream: 'halvard', operationId: 'isolateHost', params: { id: 'hst_a1' } } });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ decision: 'approval' });
    const entry = (await auditOf(TEST_IDS.acme)).filter((e) => e.action === 'action.requested').at(-1);
    expect(entry).toMatchObject({ tenantId: TEST_IDS.acme, actor: { id: 'ana', role: 'analyst' }, decision: 'approval', details: { surface: 'mcp' } });
    expect(gw.upstream.calls.some((c) => c.path.endsWith('/isolate'))).toBe(false);

    // The analyst cannot approve their own request; the SOC lead can, from their assistant.
    const id = (r.body as { approval: { id: string } }).approval.id;
    expect((await gatewayCall(client, { method: 'POST', path: `/v1/approvals/${id}/approve`, body: {} })).status).toBe(403);
    const lead = await connect(LEAD);
    try {
      expect((await gatewayCall(lead, { method: 'POST', path: `/v1/approvals/${id}/approve`, body: {} })).status).toBe(200);
    } finally {
      await lead.close();
    }
    expect(gw.upstream.calls.some((c) => c.path === '/hosts/hst_a1/isolate')).toBe(true);
  });
});

describe('tenancy through the assistant', () => {
  it('a person of one tenant cannot reach another tenant\'s approvals or records', async () => {
    const acme = await connect(ANALYST);
    const bcu = await connect(BOREALIS);
    try {
      const r = await gatewayCall(acme, { method: 'POST', path: '/v1/actions', body: { upstream: 'halvard', operationId: 'releaseHost', params: { id: 'hst_a1' } } });
      const id = (r.body as { approval: { id: string } }).approval.id;
      const peek = await gatewayCall(bcu, { method: 'GET', path: '/v1/approvals' });
      expect(JSON.stringify(peek.body)).not.toContain(id);
      expect((await gatewayCall(bcu, { method: 'POST', path: `/v1/approvals/${id}/approve`, body: {} })).status).toBe(404);
      const hosts = await gatewayCall(bcu, { method: 'GET', path: '/v1/upstreams/halvard/hosts' });
      expect(JSON.stringify(hosts.body)).not.toContain('acme-');
    } finally {
      await acme.close();
      await bcu.close();
    }
  });
});
