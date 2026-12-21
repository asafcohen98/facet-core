// The headless view against the real proxy: a company's own component gets each person's rows already
// through the Render Gate, sees only the actions they may take, and acts through the Action Gate.
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { effectScope, nextTick } from 'vue';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import { buildProxy, createDemoStack } from '@facet/proxy';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCordonClient, createCordonView, type CordonViewState } from './index';
import { useCordonView } from './vue';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const mem = createMockFlags(DEMO_FLAGS);
const { engine, demo } = await createDemoStack({
  manifestText,
  backend: createMockBilling(),
  flags: { adapter: mem, write: async (s) => { for (const [t, f] of Object.entries(s)) for (const [k, v] of Object.entries(f)) mem.set(t, k, v); } },
});
const app = await buildProxy({ engine, demo });
let url: string;
beforeAll(async () => {
  await app.listen({ host: '127.0.0.1', port: 0 });
  url = `http://127.0.0.1:${String((app.server.address() as AddressInfo).port)}`;
  await app.inject({ method: 'POST', url: '/demo/reset' });
});
afterAll(() => app.close());

const tokenFor = async (userId: string) => ((await app.inject({ method: 'POST', url: '/demo/token', payload: { userId } })).json() as { token: string }).token;
const clientFor = (userId: string) => createCordonClient({ url, getToken: () => tokenFor(userId), surface: 'own-ui' });
const ready = (view: { subscribe: (fn: (s: CordonViewState) => void) => () => void }) => new Promise<Extract<CordonViewState, { status: 'ready' }>>((resolve, reject) => {
  const stop = view.subscribe((s) => {
    if (s.status === 'ready') { queueMicrotask(() => stop()); resolve(s); }
    if (s.status === 'error' || s.status === 'unavailable') { queueMicrotask(() => stop()); reject(new Error(s.status)); }
  });
});

describe('headless view', () => {
  it('gives a viewer masked and missing fields and no actions, and support the refund', async () => {
    const vera = createCordonView(clientFor('vera@northwind'), 'invoices', { customer: 'LUMEN-114' }, { live: false });
    const v = await ready(vera);
    expect(v.fields.find((f) => f.key === 'contact_email')).toMatchObject({ masked: true });
    expect(vera.has('card_last4')).toBe(false);
    expect(v.rows.every((r) => r.actions.length === 0)).toBe(true);
    expect(JSON.stringify(v)).not.toContain('capability');

    const sam = createCordonView(clientFor('sam@northwind'), 'invoices', { customer: 'LUMEN-114' }, { live: false });
    const s = await ready(sam);
    const row = s.rows.find((r) => r.values.number === 'NW-1002')!;
    expect(sam.action(row.id, 'refund')).toMatchObject({ label: 'Refund' });
    expect(sam.has('contact_email')).toBe(true);
    const stop = sam.subscribe(() => undefined);
    expect(await sam.act(row.id, 'refund', { amount: 20 })).toMatchObject({ outcome: 'executed' });
    const after = sam.get();
    expect(after.status === 'ready' && after.rows.find((r) => r.id === row.id)?.values.refundable).toBe(100);
    expect(await sam.act('no-such-row', 'refund', { amount: 1 })).toMatchObject({ outcome: 'blocked', rule: 'view:not-offered' });
    stop();
    expect((await engine.audit('northwind')).at(-1)).toMatchObject({ kind: 'render', surface: 'own-ui' });
  });

  it('works as a Vue composable, and stops following changes when the scope ends', async () => {
    const client = clientFor('sam@northwind');
    const watch = vi.spyOn(client, 'watch');
    const scope = effectScope();
    const r = scope.run(() => useCordonView(client, 'invoices', { customer: 'LUMEN-114' }))!;
    expect(r.state.value.status).toBe('loading');
    await vi.waitFor(() => expect(r.state.value.status).toBe('ready'));
    await nextTick();
    expect(watch).toHaveBeenCalledTimes(1);
    scope.stop();
    const unsubscribed = r.view.get();
    expect(unsubscribed.status).toBe('ready');
  });
});
