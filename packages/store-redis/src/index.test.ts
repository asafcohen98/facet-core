// Single use in Redis, against a real Redis: REDIS_URL, or a redis-server started for the test when one
// is installed. Concurrent clicks with one capability run once; Redis down refuses the action.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockAuth, createMockBilling, createMockFlags, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_USERS } from '@facet/adapters';
import { createEngine, createMemoryStore, generatePem, loadSigningKeys } from '@facet/engine';
import { loadManifest } from '@facet/manifest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, withRedisCapabilities, type RedisCommands } from './index';

const haveServer = spawnSync('redis-server', ['--version']).status === 0;
const url = process.env.REDIS_URL ?? (haveServer ? `redis://127.0.0.1:${String(26000 + Math.floor(Math.random() * 2000))}` : undefined);
let server: ChildProcess | undefined;
let client: ReturnType<typeof createClient> | undefined;

beforeAll(async () => {
  if (url === undefined) return;
  if (process.env.REDIS_URL === undefined) {
    server = spawn('redis-server', ['--port', new URL(url).port, '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 300));
  }
  client = createClient({ url });
  await client.connect();
});
afterAll(async () => {
  await client?.quit();
  server?.kill();
});

describe.skipIf(url === undefined)('Redis single-use capabilities', () => {
  it('lets the first of many concurrent uses through, and only that one', async () => {
    const prefix = `t${String(Date.now())}:`;
    const store = withRedisCapabilities(createMemoryStore(), client as unknown as RedisCommands, { prefix });
    const exp = Math.floor(Date.now() / 1000) + 90;
    const results = await Promise.all(Array.from({ length: 50 }, () => store.consumeCapability('jti-1', exp)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.consumeCapability('jti-2', exp)).toBe(true);
    // The key goes away after the capability's expiry plus the grace period.
    const ttl = Number(await client!.sendCommand(['TTL', `${prefix}jti-1`]));
    expect(ttl).toBeGreaterThan(90);
    expect(ttl).toBeLessThanOrEqual(90 + 60 + 1);
  });

  it('runs the engine on it: a refund once, its replay blocked', async () => {
    const manifest = loadManifest(readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8'));
    const auth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
    const { privatePem, publicPem } = generatePem();
    const engine = createEngine({ manifest, auth, flags: createMockFlags(DEMO_FLAGS), backend: createMockBilling(), keys: await loadSigningKeys(privatePem, publicPem), store: withRedisCapabilities(createMemoryStore(), client as unknown as RedisCommands) });
    const token = await auth.tokenFor('sam@northwind');
    const r = await engine.render({ token, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    const cap = r.payload.rows.find((x) => x.values.number === 'NW-1002')!.actions[0]!.capability;
    const [a, b] = await Promise.all([engine.act({ token, capability: cap, input: { amount: 20 }, surface: 'test' }), engine.act({ token, capability: cap, input: { amount: 20 }, surface: 'test' })]);
    expect([a.outcome, b.outcome].sort()).toEqual(['blocked', 'executed']);
  });
});

describe('Redis unavailable', () => {
  it('refuses the action instead of risking a second run', async () => {
    const manifest = loadManifest(readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8'));
    const auth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
    const { privatePem, publicPem } = generatePem();
    const down: RedisCommands = { sendCommand: () => Promise.reject(new Error('connection refused')) };
    const engine = createEngine({ manifest, auth, flags: createMockFlags(DEMO_FLAGS), backend: createMockBilling(), keys: await loadSigningKeys(privatePem, publicPem), store: withRedisCapabilities(createMemoryStore(), down) });
    const token = await auth.tokenFor('sam@northwind');
    const r = await engine.render({ token, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    const cap = r.payload.rows.find((x) => x.values.number === 'NW-1002')!.actions[0]!.capability;
    expect(await engine.act({ token, capability: cap, input: { amount: 20 }, surface: 'test' })).toMatchObject({ outcome: 'blocked', rule: 'capability:unverified' });
  });
});
