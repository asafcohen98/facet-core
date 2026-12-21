// Limits and logs: a caller that floods the proxy gets 429s, and nothing personal reaches the logs.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import type { UiView } from '@facet/contract';
import { describe, expect, it } from 'vitest';
import { servingFromEnv } from './config';
import { buildProxy, createDemoStack } from './index';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const mem = createMockFlags(DEMO_FLAGS);
const { engine, demo } = await createDemoStack({
  manifestText,
  backend: createMockBilling(),
  flags: { adapter: mem, write: async () => undefined },
});

describe('rate limits', () => {
  it('limits each caller, and actions more tightly than renders, without touching health checks', async () => {
    const app = await buildProxy({ engine, demo, rateLimit: { perMinute: 5, actionsPerMinute: 2 } });
    const tok = async (userId: string) => ((await app.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;
    const sam = await tok('sam@northwind');
    const vera = await tok('vera@northwind');
    const act = (t: string) => app.inject({ method: 'POST', url: '/v1/actions', headers: { authorization: `Bearer ${t}` }, payload: { capability: 'not-a-capability' } });
    expect((await act(sam)).statusCode).not.toBe(429);
    expect((await act(sam)).statusCode).not.toBe(429);
    const third = await act(sam);
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ error: 'rate_limited' });
    expect(third.headers['retry-after']).toBeDefined();
    // Another person keeps their own allowance.
    expect((await act(vera)).statusCode).not.toBe(429);
    for (let i = 0; i < 10; i += 1) expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    await app.close();
  });

  it('reads its limits from the environment, and 0 turns them off', () => {
    expect(servingFromEnv({})).toEqual({ rateLimit: undefined, trustProxy: false });
    expect(servingFromEnv({ CORDON_RATE_LIMIT_PER_MINUTE: '300', CORDON_TRUST_PROXY: '1' })).toEqual({ rateLimit: { perMinute: 300, actionsPerMinute: 60 }, trustProxy: true });
    expect(servingFromEnv({ CORDON_ACTION_RATE_LIMIT_PER_MINUTE: '0' }).rateLimit).toBe(false);
    expect(servingFromEnv({ CORDON_TRUST_PROXY: '10.0.0.0/8' }).trustProxy).toBe('10.0.0.0/8');
    expect(() => servingFromEnv({ CORDON_RATE_LIMIT_PER_MINUTE: 'lots' })).toThrow(/whole number/);
  });
});

describe('logs', () => {
  it('carry the route and status, never the token, the query string or what was shown', async () => {
    const lines: string[] = [];
    const app = await buildProxy({ engine, demo, logger: { stream: { write: (l: string) => void lines.push(l) } } });
    const t = ((await app.inject({ method: 'POST', url: '/demo/token', payload: { userId: 'sam@northwind' } })).json() as { token: string }).token;
    const res = await app.inject({ method: 'POST', url: '/v1/render?customer=LUMEN-114', headers: { authorization: `Bearer ${t}`, cookie: 'sid=secret-cookie' }, payload: { widget: 'invoices', params: { customer: 'LUMEN-114' } } });
    const shown = (res.json() as { payload: UiView }).payload;
    const log = lines.join('');
    expect(log).toContain('"route":"/v1/render"');
    expect(log).toContain('"statusCode":200');
    expect(log).not.toContain(t);
    expect(log).not.toContain('secret-cookie');
    expect(log).not.toContain('LUMEN-114');
    expect(log).not.toContain(String(shown.rows[0]!.values.number));
    expect(log).not.toContain('remoteAddress');
    await app.close();
  });
});
