/**
 * Cross-tenant cases for the MCP server. Acme Bank's SOC lead (A), talking to an AI assistant, tries to
 * reach Borealis Credit Union's (B) records and approvals through every MCP route: the element tools
 * the model calls and the app-only gateway tool the element app calls.
 */
import { connectTestClient } from '@facet/mcp-server/testing';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import type { TenantCredential, TenantEscapeCase } from '../registry';

const SERVICE = 'mcp-server';

const tokenOf = (who: TenantCredential) => (who.headers.authorization ?? '').replace(/^Bearer /, '');

type Result = { isError?: boolean; structuredContent?: { status?: number; body?: unknown } };

async function asTenant<T>(app: FastifyInstance, who: TenantCredential, fn: (call: (name: string, args?: Record<string, unknown>) => Promise<Result>) => Promise<T>): Promise<T> {
  const client = await connectTestClient(app, tokenOf(who));
  try {
    return await fn(async (name, args = {}) => (await client.callTool({ name, arguments: args })) as Result);
  } finally {
    await client.close();
  }
}

/** B's hostnames (from B's own view) and a pending approval of B's. */
async function victimState(app: FastifyInstance, b: TenantCredential) {
  return asTenant(app, b, async (call) => {
    const hosts = await call('facet_gateway', { method: 'GET', path: '/v1/upstreams/halvard/hosts' });
    const names = ((hosts.structuredContent?.body as { data?: Array<{ hostname: string }> }).data ?? []).map((h) => h.hostname);
    const req = await call('facet_gateway', { method: 'POST', path: '/v1/actions', body: { upstream: 'halvard', operationId: 'isolateHost', params: { id: 'hst_b1' } } });
    const approvalId = (req.structuredContent?.body as { approval?: { id: string } }).approval?.id ?? '';
    expect(names.length).toBeGreaterThan(0);
    expect(approvalId).not.toBe('');
    return { names, approvalId };
  });
}

const noneOf = (body: unknown, secrets: readonly string[], where: string) => {
  const text = JSON.stringify(body ?? null);
  expect(secrets.filter((s) => text.includes(s)), `${where} leaked tenant B data`).toEqual([]);
};

export const mcpServerCases: TenantEscapeCase[] = [
  {
    service: SERVICE,
    route: 'POST /mcp',
    description: 'A reads records, the approvals queue and decides B\'s approval through element and gateway tools',
    attempt: async (app, { a, b }) => {
      const victim = await victimState(app, b);
      const secrets = [...victim.names, victim.approvalId];
      await asTenant(app, a, async (call) => {
        noneOf(await call('halvard_hosts'), secrets, 'halvard_hosts');
        noneOf(await call('halvard_hosts', { status: 'online' }), secrets, 'halvard_hosts filtered');
        const hosts = await call('facet_gateway', { method: 'GET', path: '/v1/upstreams/halvard/hosts' });
        noneOf(hosts, secrets, 'gateway list');
        const one = await call('facet_gateway', { method: 'GET', path: '/v1/upstreams/halvard/hosts/hst_b1' });
        expect(one.structuredContent?.status).toBe(404);
        noneOf(await call('facet_gateway', { method: 'GET', path: '/v1/approvals' }), secrets, 'approvals');
        const decide = await call('facet_gateway', { method: 'POST', path: `/v1/approvals/${victim.approvalId}/approve`, body: {} });
        expect(decide.structuredContent?.status).toBe(404);
        const act = await call('facet_gateway', { method: 'POST', path: '/v1/actions', body: { upstream: 'halvard', operationId: 'isolateHost', params: { id: 'hst_b1' } } });
        // A may request isolation of an id; the request is A's own and the upstream call runs with A's credential.
        noneOf(act, secrets, 'action');
      });
      // B's approval is still pending, untouched.
      await asTenant(app, b, async (call) => {
        const queue = await call('facet_gateway', { method: 'GET', path: '/v1/approvals' });
        const mine = ((queue.structuredContent?.body as { approvals?: Array<{ id: string; status: string }> }).approvals ?? []).find((x) => x.id === victim.approvalId);
        expect(mine?.status).toBe('pending');
      });
    },
  },
  ...(['GET', 'DELETE'] as const).map((method) => ({
    service: SERVICE,
    route: `${method} /mcp`,
    description: `A's ${method} on the stateless endpoint carries no data at all`,
    attempt: async (app: FastifyInstance, { a, b }: { a: TenantCredential; b: TenantCredential }) => {
      const victim = await victimState(app, b);
      const res = await app.inject({ method, url: '/mcp', headers: { ...a.headers, accept: 'application/json, text/event-stream', 'mcp-session-id': 'abc' } });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      noneOf(res.body, [...victim.names, victim.approvalId], `${method} /mcp`);
    },
  })),
];
