// The engine on the provider layer, with a policy webhook and a flag endpoint the company controls:
// a render may come from the 15 s cache, but a click is always checked live, so a permission or a flag
// taken away mid-session blocks the very next action even while the screen still shows the button.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDemoIdentity, createHttpFlagProvider, createMockAuth, createMockBilling, createWebhookPolicyProvider, DEMO_PERMISSIONS, DEMO_USERS, fromProviders, signBody, SIGNATURE_HEADER } from '@facet/adapters';
import { loadManifest } from '@facet/manifest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine, createMemoryStore, generatePem, loadSigningKeys } from './index';

const manifest = loadManifest(readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8'));
let revokedPermission = false;
let revokedFlag = false;
let badSignature = 0;
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/authorize') {
        if (req.headers[SIGNATURE_HEADER] !== signBody('hook', body)) badSignature++;
        const b = JSON.parse(body) as { action: string; subject: { roles: string[] } };
        const granted = b.subject.roles.some((r) => DEMO_PERMISSIONS[r]?.includes(b.action) === true);
        res.end(JSON.stringify(revokedPermission && b.action === 'refunds:create' ? { allow: false, reason: 'Refunds were paused by Finance.', ruleCode: 'refunds-paused' } : { allow: granted }));
      } else {
        const b = JSON.parse(body) as { key: string; context: { tenantId: string } };
        res.end(JSON.stringify({ value: b.context.tenantId === 'northwind' && !(revokedFlag && b.key === 'refunds_v2') }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const setup = async () => {
  const mock = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
  const { auth, flags } = fromProviders({
    identity: createDemoIdentity(mock),
    policy: createWebhookPolicyProvider({ url: `${base}/authorize`, hmacSecret: 'hook', timeoutMs: 1000 }),
    flags: createHttpFlagProvider({ url: `${base}/flags`, timeoutMs: 1000 }),
    renderCacheTtlMs: 15_000,
  });
  const { privatePem, publicPem } = generatePem();
  const engine = createEngine({ manifest, auth, flags, backend: createMockBilling(), keys: await loadSigningKeys(privatePem, publicPem), store: createMemoryStore() });
  const token = await mock.tokenFor('sam@northwind');
  const refundCap = async () => {
    const r = await engine.render({ token, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
    if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
    const a = r.payload.rows.find((x) => x.values.number === 'NW-1002')!.actions.find((x) => x.id === 'refund');
    return a?.capability;
  };
  return { engine, token, refundCap };
};

describe('Action Gate on the provider layer (bypassCache)', () => {
  it('a permission taken away mid-session: the cached render still shows Refund, the click is blocked live', async () => {
    revokedPermission = false;
    revokedFlag = false;
    const { engine, token, refundCap } = await setup();
    const cap = await refundCap();
    expect(cap).toBeDefined();
    revokedPermission = true;
    const stale = await refundCap(); // within the 15 s render cache
    expect(stale).toBeDefined();
    expect(await engine.act({ token, capability: stale!, input: { amount: 10 }, surface: 'test' }))
      .toMatchObject({ outcome: 'blocked', rule: 'policy:refunds-paused', reason: 'Refunds were paused by Finance.' });
    expect(badSignature).toBe(0);
  });

  it('a flag turned off mid-session: the click is blocked live on the flag', async () => {
    revokedPermission = false;
    revokedFlag = false;
    const { engine, token, refundCap } = await setup();
    const cap = await refundCap();
    revokedFlag = true;
    expect(await engine.act({ token, capability: cap!, input: { amount: 10 }, surface: 'test' })).toMatchObject({ outcome: 'blocked', rule: 'flag:refunds_v2' });
  });

  it('with nothing revoked, the click runs', async () => {
    revokedPermission = false;
    revokedFlag = false;
    const { engine, token, refundCap } = await setup();
    expect(await engine.act({ token, capability: (await refundCap())!, input: { amount: 10 }, surface: 'test' })).toMatchObject({ outcome: 'executed' });
  });
});
