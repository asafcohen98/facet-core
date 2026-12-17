// In-memory stores for unit tests and the tenant-escape suite. Same contract as Postgres/Redis.
import { chainNext, type AuditEntry, type AuditEvent } from '../core/audit';
import type { Approval, ApprovalStatus } from '../core/approvals';
import type { EncryptedSecret } from '../core/kms';
import type { GatewayStore, SessionState, Tenant, Vendor } from './types';

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryStore implements GatewayStore {
  readonly #vendors = new Map<string, Vendor>();
  readonly #keyHashes = new Map<string, string>();
  readonly #tenants = new Map<string, Tenant>();
  readonly #secrets = new Map<string, EncryptedSecret>();
  readonly #audit = new Map<string, AuditEntry[]>();
  readonly #approvals = new Map<string, Approval>();

  ping(): Promise<void> {
    return Promise.resolve();
  }
  vendorByKeyHash(keyHash: string): Promise<Vendor | undefined> {
    const id = this.#keyHashes.get(keyHash);
    return Promise.resolve(id === undefined ? undefined : this.#vendors.get(id));
  }
  tenantOfVendor(vendorId: string, tenantId: string): Promise<Tenant | undefined> {
    const t = this.#tenants.get(tenantId);
    return Promise.resolve(t !== undefined && t.vendorId === vendorId ? t : undefined);
  }
  getTenant(tenantId: string): Promise<Tenant | undefined> {
    return Promise.resolve(this.#tenants.get(tenantId));
  }
  getSecret(tenantId: string, name: string): Promise<EncryptedSecret | undefined> {
    return Promise.resolve(this.#secrets.get(`${tenantId}/${name}`));
  }
  appendAudit(event: AuditEvent): Promise<AuditEntry> {
    const chain = this.#audit.get(event.tenantId) ?? [];
    const entry = chainNext(chain.at(-1), clone(event));
    chain.push(entry);
    this.#audit.set(event.tenantId, chain);
    return Promise.resolve(clone(entry));
  }
  listAudit(tenantId: string, opts: { afterSeq?: number; limit: number }): Promise<AuditEntry[]> {
    const chain = this.#audit.get(tenantId) ?? [];
    return Promise.resolve(clone(chain.filter((e) => e.seq > (opts.afterSeq ?? 0)).slice(0, opts.limit)));
  }
  createApproval(a: Approval): Promise<void> {
    const k = `${a.tenantId}/${a.id}`;
    if (this.#approvals.has(k)) return Promise.reject(new Error('approval exists'));
    this.#approvals.set(k, clone(a));
    return Promise.resolve();
  }
  getApproval(tenantId: string, id: string): Promise<Approval | undefined> {
    const a = this.#approvals.get(`${tenantId}/${id}`);
    return Promise.resolve(a === undefined ? undefined : clone(a));
  }
  listApprovals(tenantId: string, status?: ApprovalStatus): Promise<Approval[]> {
    const out = [...this.#approvals.values()].filter((a) => a.tenantId === tenantId && (status === undefined || a.status === status));
    return Promise.resolve(clone(out.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))));
  }
  updateApproval(tenantId: string, id: string, expected: ApprovalStatus, next: Approval): Promise<boolean> {
    const k = `${tenantId}/${id}`;
    const cur = this.#approvals.get(k);
    if (cur?.status !== expected || next.tenantId !== tenantId || next.id !== id) return Promise.resolve(false);
    this.#approvals.set(k, clone(next));
    return Promise.resolve(true);
  }
  putVendor(v: Vendor, keyHash: string): Promise<void> {
    this.#vendors.set(v.id, v);
    this.#keyHashes.set(keyHash, v.id);
    return Promise.resolve();
  }
  putTenant(t: Tenant): Promise<void> {
    this.#tenants.set(t.id, t);
    return Promise.resolve();
  }
  putSecret(tenantId: string, name: string, secret: EncryptedSecret): Promise<void> {
    this.#secrets.set(`${tenantId}/${name}`, secret);
    return Promise.resolve();
  }
  /** Test hook: overwrite a stored audit entry, as an attacker with database access would. */
  tamperAudit(tenantId: string, seq: number, change: (e: AuditEntry) => AuditEntry): void {
    const chain = this.#audit.get(tenantId) ?? [];
    const i = chain.findIndex((e) => e.seq === seq);
    const e = chain[i];
    if (e !== undefined) chain[i] = change(e);
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

export class MemorySessionState implements SessionState {
  readonly #revoked = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}
  ping(): Promise<void> {
    return Promise.resolve();
  }
  revoke(jti: string, untilEpochSeconds: number): Promise<void> {
    this.#revoked.set(jti, untilEpochSeconds);
    return Promise.resolve();
  }
  isRevoked(jti: string): Promise<boolean> {
    const until = this.#revoked.get(jti);
    return Promise.resolve(until !== undefined && until * 1000 > this.now());
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}
