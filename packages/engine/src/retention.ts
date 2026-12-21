// Retention for "what they saw". The audit chain keeps only the hash of each rendered payload, so the
// payloads themselves can be purged after a retention period, or kept encrypted, and the chain still
// verifies. A purged payload reads as missing; the entry, its rule and its context stay.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { AuditEntry } from './audit';
import type { Store } from './store';

/**
 * The render snapshots that only entries from before `before` (ISO 8601) point to. A payload shown
 * again later, and every manifest snapshot, is kept.
 */
export function retiredSnapshots(entries: Iterable<AuditEntry>, before: string): Set<string> {
  const old = new Set<string>();
  const keep = new Set<string>();
  for (const e of entries) {
    if (e.snapshot === undefined) continue;
    if (e.kind === 'render' && e.at < before) old.add(e.snapshot);
    else keep.add(e.snapshot);
  }
  for (const h of keep) old.delete(h);
  return old;
}

const ENVELOPE = 'cordon.snapshot.v1';
interface Envelope { readonly enc: typeof ENVELOPE; readonly kid: string; readonly iv: string; readonly tag: string; readonly data: string }
const isEnvelope = (v: unknown): v is Envelope => typeof v === 'object' && v !== null && (v as { enc?: unknown }).enc === ENVELOPE;
const kidOf = (key: Buffer) => createHash('sha256').update(key).digest('hex').slice(0, 16);

/**
 * Encrypts snapshot payloads (AES-256-GCM, bound to their hash) before they reach the store. The
 * first key encrypts; every key decrypts, so a key can be replaced without losing old snapshots.
 * Payloads written before encryption was turned on still read.
 */
export function withEncryptedSnapshots(store: Store, keys: readonly Buffer[]): Store {
  const [current] = keys;
  if (current === undefined) throw new Error('withEncryptedSnapshots needs at least one key');
  for (const k of keys) if (k.length !== 32) throw new Error('snapshot keys must be 32 bytes');
  const byKid = new Map(keys.map((k) => [kidOf(k), k]));
  return {
    ...store,
    async putSnapshot(hash, payload) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', current, iv, { authTagLength: 16 });
      c.setAAD(Buffer.from(hash));
      const data = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
      const env: Envelope = { enc: ENVELOPE, kid: kidOf(current), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
      await store.putSnapshot(hash, env);
    },
    async getSnapshot(hash) {
      const v = await store.getSnapshot(hash);
      if (!isEnvelope(v)) return v;
      const key = byKid.get(v.kid);
      if (key === undefined) throw new Error(`snapshot ${hash.slice(0, 12)} was encrypted with a key this instance does not have`);
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(v.iv, 'base64'), { authTagLength: 16 });
      d.setAAD(Buffer.from(hash));
      d.setAuthTag(Buffer.from(v.tag, 'base64'));
      return JSON.parse(Buffer.concat([d.update(Buffer.from(v.data, 'base64')), d.final()]).toString('utf8')) as unknown;
    },
  };
}

/** A 32-byte key from base64 (CORDON_SNAPSHOT_KEY). */
export function parseSnapshotKey(b64: string): Buffer {
  const k = Buffer.from(b64.trim(), 'base64');
  if (k.length !== 32) throw new Error('a snapshot key is 32 random bytes, base64-encoded (openssl rand -base64 32)');
  return k;
}
