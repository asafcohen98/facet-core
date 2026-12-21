// "What they saw" audit log (pure part). Each tenant has its own hash chain: entry n stores the hash of
// entry n-1, and its own hash covers every field plus that link, including the hash of the exact
// redacted payload the agent received. The payload itself is stored beside the chain, keyed by that
// hash, so it can be purged for retention without breaking verification.
import { createHash } from 'node:crypto';
import { canonicalJson, type Json } from './canonical';

export const GENESIS_HASH = '0'.repeat(64);

export type AuditOutcome = 'rendered' | 'unavailable' | 'executed' | 'pending_approval' | 'blocked' | 'failed' | 'approved' | 'rejected' | 'refused' | 'updated' | 'viewed';

export interface AuditEvent {
  readonly tenantId: string;
  /** ISO 8601, from the proxy clock. */
  readonly at: string;
  /** `agent` is set when an AI agent acted for this person (the client it was). */
  readonly actor: { readonly userId: string; readonly roles: readonly string[]; readonly agent?: string; readonly name?: string; readonly agentName?: string };
  /** render | action | approval.approve | approval.reject | manifest.* | audit.snapshot.view */
  readonly kind: string;
  readonly widget: string;
  readonly action?: string;
  readonly recordId?: string;
  readonly renderId?: string;
  readonly outcome: AuditOutcome;
  /** The rule that decided, e.g. `manifest:invoices.refund#big-refund`, `flag:refunds_v2`, `capability:replayed`. */
  readonly rule: string;
  readonly reason?: string;
  /** Resolved signals at decision time: flags and their values, permission checks, field treatments. */
  readonly context: Readonly<Record<string, Json>>;
  /** sha256 of the canonical redacted payload (renders only). */
  readonly snapshot?: string;
  readonly surface: string;
}

export interface AuditEntry extends AuditEvent {
  readonly seq: number;
  readonly prevHash: string;
  readonly hash: string;
}

export const sha256 = (v: unknown): string => createHash('sha256').update(canonicalJson(v)).digest('hex');

export function hashEntry(entry: Omit<AuditEntry, 'hash'>): string {
  return sha256({ v: 1, ...entry });
}

export function chainNext(head: Pick<AuditEntry, 'seq' | 'hash'> | undefined, event: AuditEvent): AuditEntry {
  const seq = head === undefined ? 1 : head.seq + 1;
  const prevHash = head === undefined ? GENESIS_HASH : head.hash;
  const unhashed = { ...event, seq, prevHash };
  return { ...unhashed, hash: hashEntry(unhashed) };
}

export type ChainVerdict =
  | { readonly ok: true; readonly count: number; readonly head: string }
  | { readonly ok: false; readonly count: number; readonly brokenAt: number; readonly reason: string };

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
