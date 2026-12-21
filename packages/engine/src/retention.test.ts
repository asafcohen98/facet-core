import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256, type AuditEvent } from './audit';
import { parseSnapshotKey, retiredSnapshots, withEncryptedSnapshots } from './retention';
import { createMemoryStore } from './store';

const event = (at: string, kind: string, snapshot?: string): AuditEvent => ({
  tenantId: 'northwind', at, actor: { userId: 'sam@northwind', roles: ['support'] }, kind, widget: 'invoices', outcome: kind === 'render' ? 'rendered' : 'updated', rule: 'test', context: {}, surface: 'http',
  ...(snapshot === undefined ? {} : { snapshot }),
});

describe('snapshot retention', () => {
  it('purges old render payloads and keeps the chain verifiable', async () => {
    const store = createMemoryStore();
    const oldOnly = { rows: ['shown in October'] };
    const shownAgain = { rows: ['shown in October and December'] };
    const manifest = { manifest: 'version: 1' };
    for (const p of [oldOnly, shownAgain, manifest]) await store.putSnapshot(sha256(p), p);
    await store.appendAudit(event('2026-10-01T10:00:00.000Z', 'render', sha256(oldOnly)));
    await store.appendAudit(event('2026-10-01T10:00:01.000Z', 'render', sha256(shownAgain)));
    await store.appendAudit(event('2026-10-01T10:00:02.000Z', 'manifest.update', sha256(manifest)));
    await store.appendAudit(event('2026-12-20T10:00:00.000Z', 'render', sha256(shownAgain)));

    expect(await store.purgeRenderSnapshots('2026-11-21T00:00:00.000Z')).toBe(1);
    expect(await store.getSnapshot(sha256(oldOnly))).toBeUndefined();
    expect(await store.getSnapshot(sha256(shownAgain))).toEqual(shownAgain);
    expect(await store.getSnapshot(sha256(manifest))).toEqual(manifest);
    const { verifyChain } = await import('./audit');
    expect(verifyChain(await store.listAudit('northwind'), 'northwind')).toMatchObject({ ok: true, count: 4 });
  });

  it('decides from the entries alone', () => {
    expect(retiredSnapshots([], '2026-01-01')).toEqual(new Set());
  });
});

describe('encrypted snapshots', () => {
  it('stores ciphertext, reads back the payload, and survives a key change', async () => {
    const inner = createMemoryStore();
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const payload = { rows: [{ contact_email: 'dana@acme.example' }] };
    const hash = sha256(payload);
    await withEncryptedSnapshots(inner, [k1]).putSnapshot(hash, payload);
    expect(JSON.stringify(await inner.getSnapshot(hash))).not.toContain('dana@acme.example');
    // k2 now encrypts, k1 still decrypts what it wrote.
    const rotated = withEncryptedSnapshots(inner, [k2, k1]);
    expect(await rotated.getSnapshot(hash)).toEqual(payload);
    await expect(withEncryptedSnapshots(inner, [k2]).getSnapshot(hash)).rejects.toThrow(/key this instance does not have/);
  });

  it('refuses a payload moved under another hash, and still reads plain payloads from before', async () => {
    const inner = createMemoryStore();
    const enc = withEncryptedSnapshots(inner, [randomBytes(32)]);
    const a = { rows: ['a'] };
    await enc.putSnapshot(sha256(a), a);
    await inner.putSnapshot('f'.repeat(64), await inner.getSnapshot(sha256(a)));
    await expect(enc.getSnapshot('f'.repeat(64))).rejects.toThrow();
    const plain = { rows: ['before encryption'] };
    await inner.putSnapshot(sha256(plain), plain);
    expect(await enc.getSnapshot(sha256(plain))).toEqual(plain);
  });

  it('takes a 32-byte base64 key and nothing else', () => {
    expect(parseSnapshotKey(randomBytes(32).toString('base64'))).toHaveLength(32);
    expect(() => parseSnapshotKey('c2hvcnQ=')).toThrow(/32 random bytes/);
  });
});
