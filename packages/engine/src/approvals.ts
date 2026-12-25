// Approval records (pure part). A request is fixed when it is created: its hash covers tenant, widget,
// action, record, input and requester. The approver's decision is signed by the proxy over that hash,
// and both are checked again right before execution, so a request edited in storage does not run.
import { createHash, webcrypto } from 'node:crypto';
import { canonicalJson, type Json } from './canonical';
import type { SigningKeys } from './keys';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'expired';

export interface ApprovalRequest {
  readonly tenantId: string;
  readonly widget: string;
  readonly action: string;
  readonly label: string;
  readonly recordId: string;
  /** Where the record sits, beyond its id (the capability's scope): re-read and acted on there. */
  readonly scope?: Readonly<Record<string, string>>;
  /** How people name the record (the first text field models may see, e.g. NW-1001). Display only: not in the hash. */
  readonly recordName?: string;
  readonly input: Readonly<Record<string, Json>>;
  /** `name` and `agentName` are for display; the rules read userId, roles and agent. */
  readonly requestedBy: { readonly userId: string; readonly roles: readonly string[]; readonly agent?: string; readonly name?: string; readonly agentName?: string };
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly approvers: readonly string[];
  readonly rule: string;
  readonly reason: string;
  readonly renderId: string;
}

export interface Approval extends ApprovalRequest {
  readonly id: string;
  readonly requestHash: string;
  readonly status: ApprovalStatus;
  readonly decidedBy?: { readonly userId: string; readonly roles: readonly string[] };
  readonly decidedAt?: string;
  readonly signature?: string;
  /** The key that signed the decision (rotation). Absent on records signed before rotation existed. */
  readonly signatureKid?: string;
  readonly result?: { readonly status: number; readonly ok: boolean };
}

export function requestHash(r: ApprovalRequest): string {
  const { tenantId, widget, action, recordId, scope, input, requestedBy, requestedAt } = r;
  // A scope is part of what was asked for; requests without one hash as they always did.
  return createHash('sha256').update(canonicalJson({ v: 1, tenantId, widget, action, recordId, ...(scope === undefined ? {} : { scope }), input, requestedBy, requestedAt })).digest('hex');
}

const signedBytes = (id: string, hash: string, approverId: string, decidedAt: string): Uint8Array =>
  new TextEncoder().encode(`facet-approval:v1:${id}:${hash}:${approverId}:${decidedAt}`);

export async function signApproval(keys: SigningKeys, id: string, hash: string, approverId: string, decidedAt: string): Promise<string> {
  const sig = await webcrypto.subtle.sign('Ed25519', keys.privateKey, signedBytes(id, hash, approverId, decidedAt));
  return Buffer.from(sig).toString('base64url');
}

export async function verifyApproval(keys: SigningKeys, a: Approval): Promise<boolean> {
  if (a.status !== 'approved' || a.signature === undefined || a.decidedBy === undefined || a.decidedAt === undefined) return false;
  if (requestHash(a) !== a.requestHash) return false;
  const key = keys.verifiers.get(a.signatureKid ?? keys.kid);
  if (key === undefined) return false;
  return webcrypto.subtle.verify('Ed25519', key, Buffer.from(a.signature, 'base64url'), signedBytes(a.id, a.requestHash, a.decidedBy.userId, a.decidedAt));
}

export type ApproveCheck = { readonly ok: true } | { readonly ok: false; readonly rule: string; readonly reason: string };

export function canDecide(a: Approval, approver: { userId: string; roles: readonly string[]; tenantId: string }, now: number): ApproveCheck {
  if (approver.tenantId !== a.tenantId) return { ok: false, rule: 'approval:not-found', reason: 'No such approval request.' };
  if (a.status !== 'pending') return { ok: false, rule: 'approval:not-pending', reason: `This request is already ${a.status}.` };
  if (Date.parse(a.expiresAt) <= now) return { ok: false, rule: 'approval:expired', reason: 'This request has expired.' };
  if (approver.userId === a.requestedBy.userId) return { ok: false, rule: 'approval:no-self-approval', reason: 'You cannot approve your own request.' };
  if (!a.approvers.some((r) => approver.roles.includes(r))) return { ok: false, rule: 'approval:role-not-approver', reason: `Only ${a.approvers.join(' or ')} may approve this.` };
  return { ok: true };
}
