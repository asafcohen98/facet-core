import { describe, expect, it } from 'vitest';
import { parseSpec } from '@facet/spec-parser';
import spec from '../../../../specs/halvard.json' with { type: 'json' };
import { GatewayError, GatewaySession, actionParams, governed, pathParamNames, type ActionDecision } from './gateway';

const model = parseSpec(spec);
const hosts = model.resources.find((r) => r.id === 'hosts');
if (hosts === undefined) throw new Error('hosts');
const isolate = hosts.actions.find((a) => a.operationId === 'isolateHost');
if (isolate === undefined) throw new Error('isolateHost');

describe('action parameters', () => {
  it('reads path parameter names', () => {
    expect(pathParamNames('/a/{realm}/users/{id}/x')).toEqual(['realm', 'id']);
  });
  it('fills the record id from the spec id field, never from the label', () => {
    expect(actionParams(hosts, isolate, { id: 'hst_1', hostname: 'acme-ws-0142' })).toEqual({ id: 'hst_1' });
  });
  it('refuses when there is no record or no id', () => {
    expect(actionParams(hosts, isolate, undefined)).toBeUndefined();
    expect(actionParams(hosts, isolate, { hostname: 'x' })).toBeUndefined();
    expect(actionParams(hosts, isolate, { id: { nested: true } })).toBeUndefined();
  });
  it('fills scope parameters from the scope, not from the record', () => {
    const scoped = { ...hosts, scopeParams: ['realm'] };
    expect(actionParams(scoped, { path: '/r/{realm}/hosts/{id}/x' }, { id: 'h', realm: 'evil' }, { realm: 'main' })).toEqual({ realm: 'main', id: 'h' });
    expect(actionParams(scoped, { path: '/r/{realm}/hosts/{id}/x' }, { id: 'h' })).toBeUndefined();
  });
});

describe('gateway decisions drive the buttons', () => {
  const d = (operationId: string, decision: ActionDecision['decision'], reason: string): ActionDecision => ({ upstream: 'halvard', operationId, element: 'halvard.hosts', decision, reason, rule: 'r' });
  it('replaces the inferred policy with the gateway decision and reason', () => {
    const g = governed(hosts, [d('isolateHost', 'approval', 'Needs a SOC lead.'), d('releaseHost', 'allow', 'ok')]);
    expect(g.actions.map((a) => [a.operationId, a.policy, a.policyReason])).toEqual([
      ['isolateHost', 'approval', 'Needs a SOC lead.'],
      ['releaseHost', 'allow', 'ok'],
    ]);
    // Labels stay the spec's (principle 4).
    expect(g.actions.map((a) => a.label)).toEqual(hosts.actions.map((a) => a.label));
  });
  it('blocks actions the gateway did not return', () => {
    expect(governed(hosts, []).actions.every((a) => a.policy === 'block')).toBe(true);
  });
});

describe('element session', () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('mints through the vendor backend, sends the bearer token to the gateway, and refreshes near expiry', async () => {
    let now = Date.parse('2026-12-17T12:00:00Z');
    const calls: { url: string; auth: string | null }[] = [];
    let n = 0;
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
      if (url === '/api/facet-session') {
        n += 1;
        expect(JSON.parse(String(init?.body))).toEqual({ as: 'analyst' });
        return json(200, { token: `t${String(n)}`, expiresAt: new Date(now + 600_000).toISOString(), user: { id: 'ana', role: 'analyst' }, gateway: 'http://gw' });
      }
      return json(200, { ok: true });
    }) as typeof fetch;
    const s = new GatewaySession('analyst', fetchFn, () => now);
    await Promise.all([s.get('/v1/session'), s.get('/v1/actions')]);
    expect(n).toBe(1); // concurrent requests share one mint
    now += 545_000; // 55 s left: refresh
    await s.get('/v1/session');
    expect(n).toBe(2);
    expect(calls.filter((c) => c.url.startsWith('http://gw')).map((c) => c.auth)).toEqual(['Bearer t1', 'Bearer t1', 'Bearer t2']);
  });

  it('turns gateway refusals into errors with the rule', async () => {
    const fetchFn = (async (input: RequestInfo | URL) =>
      String(input) === '/api/facet-session'
        ? json(200, { token: 't', expiresAt: new Date(Date.now() + 600_000).toISOString(), user: { id: 'a', role: 'analyst' }, gateway: 'http://gw' })
        : json(403, { error: 'blocked', message: 'Only a SOC lead may do this.', rule: 'policy:halvard#revokeUserSessions:requesters' })) as typeof fetch;
    const err = await new GatewaySession('analyst', fetchFn).post('/v1/actions', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect(err).toMatchObject({ status: 403, code: 'blocked', rule: 'policy:halvard#revokeUserSessions:requesters' });
  });
});
