// Approval records (pure part). A request is fixed when it is created: its hash covers tenant,
// operation, parameters, body and requester. The approver's decision is signed by the gateway over
// that hash, and the hash is checked again right before execution, so a request edited in the
// database after approval does not run.
import { createHash, webcrypto } from 'node:crypto';
import { canonicalJson, type Json } from './canonical';
import type { SigningKeys } from './keys';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'expired';

export interface ApprovalRequest {
  readonly tenantId: string;
  readonly upstream: string;
  readonly operationId: string;
  /** Human label from the spec, for the approver ("Isolate host"). */
  readonly label: string;
  readonly element: string;
  readonly pathParams: Readonly<Record<string, string>>;
  readonly body: Json | null;
  readonly requestedBy: { readonly userId: string; readonly role: string };
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly approvers: readonly string[];
  readonly rule: string;
}

export interface Approval extends ApprovalRequest {
  readonly id: string;
  readonly requestHash: string;
  readonly status: ApprovalStatus;
  readonly decidedBy?: { readonly userId: string; readonly role: string };
  readonly decidedAt?: string;
  readonly note?: string;
  readonly signature?: string;
  readonly result?: { readonly status: number; readonly ok: boolean };
}

export function requestHash(r: ApprovalRequest): string {
  const { tenantId, upstream, operationId, pathParams, body, requestedBy, requestedAt } = r;
  return createHash('sha256').update(canonicalJson({ v: 1, tenantId, upstream, operationId, pathParams, body, requestedBy, requestedAt })).digest('hex');
}

const signedBytes = (id: string, hash: string, approverId: string, decidedAt: string): Uint8Array =>
  new TextEncoder().encode(`facet-approval:v1:${id}:${hash}:${approverId}:${decidedAt}`);

export async function signApproval(keys: SigningKeys, id: string, hash: string, approverId: string, decidedAt: string): Promise<string> {
  const sig = await webcrypto.subtle.sign('Ed25519', keys.privateKey, signedBytes(id, hash, approverId, decidedAt));
  return Buffer.from(sig).toString('base64url');
}

/** True only if the record is approved, unchanged since it was requested, and signed by this gateway. */
export async function verifyApproval(keys: SigningKeys, a: Approval): Promise<boolean> {
  if (a.status !== 'approved' || a.signature === undefined || a.decidedBy === undefined || a.decidedAt === undefined) return false;
  if (requestHash(a) !== a.requestHash) return false;
  return webcrypto.subtle.verify('Ed25519', keys.publicKey, Buffer.from(a.signature, 'base64url'), signedBytes(a.id, a.requestHash, a.decidedBy.userId, a.decidedAt));
}

export type ApproveCheck = { ok: true } | { ok: false; status: 403 | 409 | 410; rule: string; reason: string };

/** May this user decide this approval now? Pure. */
export function canDecide(a: Approval, approver: { userId: string; role: string }, now: number): ApproveCheck {
  if (a.status !== 'pending') return { ok: false, status: 409, rule: 'approval:not-pending', reason: `This request is already ${a.status}.` };
  if (Date.parse(a.expiresAt) <= now) return { ok: false, status: 410, rule: 'approval:expired', reason: 'This request has expired.' };
  if (approver.userId === a.requestedBy.userId) return { ok: false, status: 403, rule: 'approval:no-self-approval', reason: 'You cannot approve your own request.' };
  if (!a.approvers.includes(approver.role)) return { ok: false, status: 403, rule: 'approval:role-not-approver', reason: 'Your role may not approve this action.' };
  return { ok: true };
}
