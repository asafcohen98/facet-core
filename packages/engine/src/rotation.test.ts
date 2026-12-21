// Key rotation: two instances mid-rotation (one signs with the old key, one with the new, each accepts
// both) accept each other's capabilities and approvals; an instance that does not list a key refuses it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockAuth, createMockBilling, createMockFlags, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_USERS } from '@facet/adapters';
import { loadManifest } from '@facet/manifest';
import { describe, expect, it } from 'vitest';
import { createEngine, createMemoryStore, generatePem, loadSigningKeys, verifyApproval } from './index';

const manifest = loadManifest(readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8'));

describe('signing key rotation', () => {
  it('capabilities and approvals cross instances signing with different keys, as long as each accepts the other', async () => {
    const oldKey = generatePem();
    const newKey = generatePem();
    const auth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
    const store = createMemoryStore();
    const backend = createMockBilling();
    const flags = createMockFlags(DEMO_FLAGS);
    const make = async (sign: { privatePem: string; publicPem: string }, accept: string[]) =>
      createEngine({ manifest, auth, flags, backend, store, keys: await loadSigningKeys(sign.privatePem, sign.publicPem, accept) });
    const a = await make(oldKey, [newKey.publicPem]); // not yet switched
    const b = await make(newKey, [oldKey.publicPem]); // already switched
    const strict = await make(newKey, []); // forgot the old key

    expect(a.jwks().keys).toHaveLength(2);
    const sam = await auth.tokenFor('sam@northwind');
    const render = async (e: typeof a, number: string) => {
      const r = await e.render({ token: sam, widget: 'invoices', params: { customer: 'LUMEN-114' }, surface: 'test' });
      if (!r.ok || r.payload.kind === 'unavailable') throw new Error('expected a view');
      return r.payload.rows.find((x) => x.values.number === number)!.actions[0]!.capability;
    };
    expect(await b.act({ token: sam, capability: await render(a, 'NW-1002'), input: { amount: 5 }, surface: 'test' })).toMatchObject({ outcome: 'executed' });
    expect(await strict.act({ token: sam, capability: await render(a, 'NW-1002'), input: { amount: 5 }, surface: 'test' })).toMatchObject({ outcome: 'blocked', rule: 'capability:invalid' });

    // A $740 refund asked on A, approved on B (signed with the new key), and the signature still checks on A.
    const pending = await a.act({ token: sam, capability: await render(a, 'NW-1001'), input: { amount: 740 }, surface: 'test' });
    expect(pending).toMatchObject({ outcome: 'pending_approval' });
    expect(await b.decide(await auth.tokenFor('fiona@northwind'), pending.approvalId!, 'approve', 'test')).toMatchObject({ outcome: 'executed' });
    const approval = (await store.getApproval('northwind', pending.approvalId!))!;
    expect(approval.signatureKid).toBe((await loadSigningKeys(newKey.privatePem, newKey.publicPem)).kid);
    expect(await verifyApproval(await loadSigningKeys(oldKey.privatePem, oldKey.publicPem, [newKey.publicPem]), { ...approval, status: 'approved' })).toBe(true);
    expect(await verifyApproval(await loadSigningKeys(oldKey.privatePem, oldKey.publicPem), { ...approval, status: 'approved' })).toBe(false);
  });
});
