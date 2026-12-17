// Hash-chained audit log (pure part). Each tenant has its own chain: entry n stores the hash of
// entry n-1, and its own hash covers every field plus that link. Changing, removing or reordering
// any entry breaks verification from that point on.
import { createHash } from 'node:crypto';
import { canonicalJson, type Json } from './canonical';

export const GENESIS_HASH = '0'.repeat(64);

export type AuditDecision = 'allow' | 'mask' | 'approval' | 'block' | 'deny';

export interface AuditActor {
  readonly type: 'user' | 'vendor' | 'system';
  readonly id: string;
  readonly role?: string;
}

export interface AuditEvent {
  readonly tenantId: string;
  /** ISO 8601, set by the gateway clock. */
  readonly at: string;
  readonly actor: AuditActor;
  /** What happened: session.issued, read, action.requested, approval.approved, action.executed… */
  readonly action: string;
  readonly decision?: AuditDecision;
  /** The rule that made the decision (principle 2a: every decision is logged with its rule). */
  readonly rule?: string;
  /** What it was about: upstream, operation, path params, approval id. Never upstream response data. */
  readonly target?: Readonly<Record<string, Json>>;
  readonly details?: Readonly<Record<string, Json>>;
}

export interface AuditEntry extends AuditEvent {
  /** 1-based position in the tenant's chain. */
  readonly seq: number;
  readonly prevHash: string;
  readonly hash: string;
}

export function hashEntry(entry: Omit<AuditEntry, 'hash'>): string {
  const { tenantId, at, actor, action, decision, rule, target, details, seq, prevHash } = entry;
  const body = { v: 1, tenantId, at, actor, action, decision, rule, target, details, seq, prevHash };
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}

/** The next entry after `head` (undefined for the first entry of a chain). */
export function chainNext(head: Pick<AuditEntry, 'seq' | 'hash'> | undefined, event: AuditEvent): AuditEntry {
  const seq = head === undefined ? 1 : head.seq + 1;
  const prevHash = head === undefined ? GENESIS_HASH : head.hash;
  const unhashed = { ...event, seq, prevHash };
  return { ...unhashed, hash: hashEntry(unhashed) };
}

export type ChainVerdict =
  | { readonly ok: true; readonly count: number; readonly head: string }
  | { readonly ok: false; readonly count: number; readonly brokenAt: number; readonly reason: string };

/** Verifies a whole tenant chain, in seq order. */
export function verifyChain(entries: readonly AuditEntry[], tenantId: string): ChainVerdict {
  let prev = GENESIS_HASH;
  let expectedSeq = 1;
  for (const e of entries) {
    const fail = (reason: string): ChainVerdict => ({ ok: false, count: entries.length, brokenAt: e.seq, reason });
    if (e.tenantId !== tenantId) return fail('entry belongs to another tenant');
    if (e.seq !== expectedSeq) return fail(`expected seq ${String(expectedSeq)}`);
    if (e.prevHash !== prev) return fail('previous-hash link does not match');
    const { hash, ...rest } = e;
    if (hashEntry(rest) !== hash) return fail('entry content does not match its hash');
    prev = hash;
    expectedSeq += 1;
  }
  return { ok: true, count: entries.length, head: prev };
}
