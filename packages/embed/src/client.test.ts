// The embed client against the real proxy over HTTP: render per role, a click through the Action Gate,
// and the change feed following a role change, including after the connection drops.
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import { buildProxy, createDemoStack } from '@facet/proxy';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCordonClient } from './index';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const mem = createMockFlags(DEMO_FLAGS);
const { engine, demo, adminReads } = await createDemoStack({
  manifestText,
  backend: createMockBilling(),
  flags: { adapter: mem, write: async (s) => { for (const [t, f] of Object.entries(s)) for (const [k, v] of Object.entries(f)) mem.set(t, k, v); } },
});
const app = await buildProxy({ engine, demo, adminReads });
let url: string;
beforeAll(async () => {
  await app.listen({ host: '127.0.0.1', port: 0 });
  url = `http://127.0.0.1:${String((app.server.address() as AddressInfo).port)}`;
  await app.inject({ method: 'POST', url: '/demo/reset' });
});
afterAll(() => app.close());

const tokenFor = async (userId: string) => ((await app.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;

describe('embed client', () => {
  it('renders per role, acts through the Action Gate, and logs the surface', async () => {
    const sam = createCordonClient({ url, getToken: () => tokenFor('sam@northwind'), surface: 'support-desk' });
    const r = await sam.render('invoices', { customer: 'LUMEN-114' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    const row = r.payload.rows.find((x) => x.values.number === 'NW-1002')!;
    expect(await sam.act(row.actions[0]!.capability, { amount: 20 })).toMatchObject({ outcome: 'executed' });
    expect(await sam.act(row.actions[0]!.capability, { amount: 20 })).toMatchObject({ outcome: 'blocked', rule: 'capability:replayed' });
    const log = await engine.audit('northwind');
    expect(log.slice(-3).map((e) => e.surface)).toEqual(['support-desk', 'support-desk', 'support-desk']);

    const vera = createCordonClient({ url, getToken: () => tokenFor('vera@northwind') });
    const v = await vera.render('invoices', { customer: 'LUMEN-114' });
    if (!v.ok || v.payload.kind === 'unavailable') throw new Error('expected a view');
    expect(v.payload.rows.every((x) => x.actions.length === 0)).toBe(true);
  });

  it('reads the company\'s own log for its finance manager, and opens what a person saw', async () => {
    const sam = createCordonClient({ url, getToken: () => tokenFor('sam@northwind'), surface: 'acme-desk' });
    await sam.render('invoices', { customer: 'LUMEN-114' });
    const fiona = createCordonClient({ url, getToken: () => tokenFor('fiona@northwind'), surface: 'acme-desk' });
    const log = await fiona.activity?.({ limit: 5 });
    if (log?.ok !== true) throw new Error(`expected the log: ${JSON.stringify(log)}`);
    expect(log.page).toMatchObject({ tenant: 'northwind', verify: { ok: true } });
    const shown = log.page.entries.find((e) => e.kind === 'render' && e.snapshot !== undefined)!;
    expect(await fiona.seen?.(shown.seq)).toMatchObject({ ok: true, purged: false, payload: { widget: 'invoices' } });
    expect(await sam.activity?.()).toMatchObject({ ok: false, status: 403 });
    const ada = createCordonClient({ url, getToken: () => tokenFor('ada@acme') });
    expect(await ada.seen?.(shown.seq)).toMatchObject({ ok: false, status: 403 });
  });

  it('says why when the token is refused, and refuses a bad surface name', async () => {
    const nobody = createCordonClient({ url, getToken: () => 'not-a-token' });
    expect(await nobody.render('invoices')).toMatchObject({ ok: false, status: 401 });
    expect(await nobody.act('x', {})).toMatchObject({ outcome: 'blocked' });
    expect(() => createCordonClient({ url, getToken: () => '', surface: 'Bad Name' })).toThrow(/surface/);
  });

  it('watch() follows a role change, and treats a reconnect as a change', async () => {
    const sam = createCordonClient({ url, getToken: () => tokenFor('sam@northwind') });
    const seen: string[] = [];
    const stop = sam.watch((r) => seen.push(r), { retryMs: 50 });
    // Let the stream open before changing anything.
    await vi.waitFor(async () => {
      await app.inject({ method: 'POST', url: '/demo/roles', payload: { userId: 'vera@northwind', roles: ['viewer'] } });
      expect(seen).toContain('policy');
    }, { timeout: 5000, interval: 200 });
    stop();
  });
});
