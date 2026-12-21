// State the proxy keeps: the audit chain and its snapshots, used capability ids, approvals. In memory for
// the POC (one process); the interface is what a Postgres + Redis implementation provides later.
import { chainNext, type AuditEntry, type AuditEvent } from './audit';
import { retiredSnapshots } from './retention';
import type { Approval, ApprovalStatus } from './approvals';

export interface Store {
  appendAudit(event: AuditEvent): Promise<AuditEntry>;
  listAudit(tenantId: string): Promise<readonly AuditEntry[]>;
  putSnapshot(hash: string, payload: unknown): Promise<void>;
  getSnapshot(hash: string): Promise<unknown>;
  /** Deletes the render payloads that only entries from before `before` (ISO 8601) point to. Returns how many. */
  purgeRenderSnapshots(before: string): Promise<number>;
  /** True the first time a capability id is seen, false on every replay. */
  consumeCapability(jti: string, expiresAt: number): Promise<boolean>;
  createApproval(a: Approval): Promise<void>;
  getApproval(tenantId: string, id: string): Promise<Approval | undefined>;
  listApprovals(tenantId: string): Promise<readonly Approval[]>;
  /** Compare-and-set on status, so two approvers cannot both execute. */
  updateApproval(tenantId: string, id: string, expected: ApprovalStatus, next: Approval): Promise<boolean>;
  /** Live feed of audit entries (the console's audit panel). Returns an unsubscribe function. */
  subscribe(listener: (e: AuditEntry) => void): () => void;
}

export interface MemoryStore extends Store {
  /** Demo only: edits one stored audit entry in place, as an attacker with database access would. */
  tamper(tenantId: string, seq: number): boolean;
  /** Demo only: forgets everything (a fresh start for the harness). */
  clear(): void;
}

export function createMemoryStore(clock: () => number = Date.now): MemoryStore {
  const chains = new Map<string, AuditEntry[]>();
  const snapshots = new Map<string, unknown>();
  const used = new Map<string, number>();
  const approvals = new Map<string, Approval>();
  const listeners = new Set<(e: AuditEntry) => void>();
  return {
    async appendAudit(event) {
      const chain = chains.get(event.tenantId) ?? [];
      const entry = chainNext(chain.at(-1), event);
      chain.push(entry);
      chains.set(event.tenantId, chain);
      for (const l of listeners) l(entry);
      return entry;
    },
    async listAudit(tenantId) {
      return [...(chains.get(tenantId) ?? [])];
    },
    async putSnapshot(hash, payload) {
      snapshots.set(hash, structuredClone(payload));
    },
    async getSnapshot(hash) {
      return structuredClone(snapshots.get(hash));
    },
    async purgeRenderSnapshots(before) {
      const gone = retiredSnapshots([...chains.values()].flat(), before);
      for (const h of gone) snapshots.delete(h);
      return gone.size;
    },
    async consumeCapability(jti, expiresAt) {
      const nowS = clock() / 1000;
      for (const [k, exp] of used) if (exp < nowS - 60) used.delete(k);
      if (used.has(jti)) return false;
      used.set(jti, expiresAt);
      return true;
    },
    async createApproval(a) {
      approvals.set(`${a.tenantId}/${a.id}`, a);
    },
    async getApproval(tenantId, id) {
      return approvals.get(`${tenantId}/${id}`);
    },
    async listApprovals(tenantId) {
      return [...approvals.values()].filter((a) => a.tenantId === tenantId).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
    },
    async updateApproval(tenantId, id, expected, next) {
      const k = `${tenantId}/${id}`;
      if (approvals.get(k)?.status !== expected) return false;
      approvals.set(k, next);
      return true;
    },
    clear() {
      chains.clear();
      snapshots.clear();
      used.clear();
      approvals.clear();
    },
    tamper(tenantId, seq) {
      const chain = chains.get(tenantId);
      const i = chain?.findIndex((e) => e.seq === seq) ?? -1;
      const e = chain?.[i];
      if (chain === undefined || e === undefined) return false;
      chain[i] = { ...e, outcome: e.outcome === 'blocked' ? 'executed' : 'blocked', reason: 'edited after the fact' };
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
