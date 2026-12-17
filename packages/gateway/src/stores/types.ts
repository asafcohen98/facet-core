// Storage the gateway needs. Every tenant-scoped method takes the tenant id from the verified
// session, never from the request; the Postgres store also enforces it with row-level security.
import type { Approval, ApprovalStatus } from '../core/approvals';
import type { AuditEntry, AuditEvent } from '../core/audit';
import type { EncryptedSecret } from '../core/kms';

export interface Vendor {
  readonly id: string;
  readonly name: string;
}

export interface Tenant {
  readonly id: string;
  readonly vendorId: string;
  readonly name: string;
  readonly dataResidency: string;
  /** The vendor's plan for this customer, e.g. `standard` or `enterprise`. */
  readonly tier: string;
}

export interface GatewayStore {
  ping(): Promise<void>;
  /** Vendor that owns a server key (looked up by SHA-256 of the key). */
  vendorByKeyHash(keyHash: string): Promise<Vendor | undefined>;
  /** A tenant, only if it belongs to this vendor. */
  tenantOfVendor(vendorId: string, tenantId: string): Promise<Tenant | undefined>;
  /** The session's own tenant (id from the verified token): tier and residency for render policies. */
  getTenant(tenantId: string): Promise<Tenant | undefined>;
  getSecret(tenantId: string, name: string): Promise<EncryptedSecret | undefined>;
  /** Appends to the tenant's chain atomically and returns the stored entry. */
  appendAudit(event: AuditEvent): Promise<AuditEntry>;
  listAudit(tenantId: string, opts: { afterSeq?: number; limit: number }): Promise<AuditEntry[]>;
  createApproval(a: Approval): Promise<void>;
  getApproval(tenantId: string, id: string): Promise<Approval | undefined>;
  listApprovals(tenantId: string, status?: ApprovalStatus): Promise<Approval[]>;
  /** Replaces the record only if its status is still `expected`. Returns false if someone else won. */
  updateApproval(tenantId: string, id: string, expected: ApprovalStatus, next: Approval): Promise<boolean>;

  // Provisioning (seed scripts, Studio in M7b). Not reachable from element sessions.
  putVendor(v: Vendor, keyHash: string): Promise<void>;
  putTenant(t: Tenant): Promise<void>;
  putSecret(tenantId: string, name: string, secret: EncryptedSecret): Promise<void>;
  close(): Promise<void>;
}

export interface SessionState {
  ping(): Promise<void>;
  /** Revoked until the token's own expiry (epoch seconds); after that it is invalid anyway. */
  revoke(jti: string, untilEpochSeconds: number): Promise<void>;
  isRevoked(jti: string): Promise<boolean>;
  close(): Promise<void>;
}
