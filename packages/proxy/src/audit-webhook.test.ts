import { createHmac } from 'node:crypto';
import { createMemoryStore, type AuditEvent } from '@facet/engine';
import { describe, expect, it } from 'vitest';
import { auditWebhooksFromEnv, startAuditForwarder } from './audit-webhook';

const event = (tenantId: string, n: number): AuditEvent => ({
  tenantId, at: new Date(Date.UTC(2026, 11, 21, 9, 0, n)).toISOString(), actor: { userId: 'sam', roles: ['support'] },
  kind: 'render', widget: 'invoices', outcome: 'rendered', rule: 'r', context: {}, surface: 'test',
});
const SECRET = 'a-webhook-secret-of-at-least-32-chars!';

describe('activity log sent to each organisation\'s own collector', () => {
  it('posts its entries in order, signed, and nothing from other organisations; retries a failure', async () => {
    const store = createMemoryStore();
    const got: { body: string; sig: string }[] = [];
    let failOnce = true;
    const stop = startAuditForwarder({
      store, targets: { acme: { url: 'https://siem.acme.example/cordon', secret: SECRET } }, retryDelaysMs: [1],
      fetch: async (_url, init) => {
        if (failOnce) {
          failOnce = false;
          return new Response('', { status: 503 });
        }
        got.push({ body: String(init?.body), sig: String((init?.headers as Record<string, string>)['x-cordon-signature']) });
        return new Response('', { status: 202 });
      },
    });
    await store.appendAudit(event('acme', 1));
    await store.appendAudit(event('other', 2));
    await store.appendAudit(event('acme', 3));
    await new Promise((r) => setTimeout(r, 50));
    stop();
    expect(got.map((g) => (JSON.parse(g.body) as { entry: { seq: number } }).entry.seq)).toEqual([1, 2]);
    for (const g of got) expect(g.sig).toBe(`sha256=${createHmac('sha256', SECRET).update(g.body).digest('hex')}`);
  });

  it('refuses plain http and short secrets', () => {
    const store = createMemoryStore();
    expect(() => startAuditForwarder({ store, targets: { acme: { url: 'http://siem.example', secret: SECRET } } })).toThrow(/https/);
    expect(() => startAuditForwarder({ store, targets: { acme: { url: 'https://siem.example', secret: 'short' } } })).toThrow(/32/);
    expect(auditWebhooksFromEnv({})).toBeUndefined();
  });
});
