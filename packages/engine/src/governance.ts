// Who may change the manifest, and how. A change is proposed by one admin and applied only when a
// second admin approves it (four eyes); the proposer cannot approve their own. A proposal made against
// an older version is refused, so nobody approves a diff that no longer describes what will change.
// Going back to a version that was already approved and in force takes one admin. Everything is written
// to a deployment-wide audit chain (GOVERNANCE_CHAIN), which is also where the proxy reads, at start-up,
// which version is in force: the latest approved one wins over the file it booted from.
import { randomUUID } from 'node:crypto';
import { diffManifests, loadManifest, ManifestError, type Manifest, type ManifestChange } from '@facet/manifest';
import type { AuthAdapter, Principal } from '@facet/adapters';
import { AuthError } from '@facet/adapters';
import { sha256, type AuditEntry } from './audit';
import type { Json } from './canonical';
import type { Engine } from './engine';
import type { Store } from './store';

export const GOVERNANCE_CHAIN = '_cordon';
export const PERMISSION_PROPOSE = 'cordon:manifest.propose';
export const PERMISSION_APPROVE = 'cordon:manifest.approve';

export type ProposalStatus = 'pending' | 'applied' | 'rejected';

export interface ManifestProposal {
  readonly id: string;
  /** Hash of the proposed manifest text (its snapshot). */
  readonly hash: string;
  /** Hash of the version it was proposed against. */
  readonly base: string;
  readonly note: string;
  readonly changes: readonly ManifestChange[];
  readonly proposedBy: string;
  readonly proposedAt: string;
  readonly status: ProposalStatus;
  readonly decidedBy?: string;
  readonly decidedAt?: string;
  readonly reason?: string;
}

export interface ManifestVersion {
  readonly hash: string;
  readonly at: string;
  readonly by: string;
  readonly via: 'initial' | 'approved' | 'rollback';
  readonly proposalId?: string;
}

export type GovernanceResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: 400 | 401 | 403 | 404 | 409 | 422; readonly reason: string; readonly problems?: readonly string[] };

export interface ManifestGovernance {
  /** Takes on the latest approved version recorded in the store. Call once at start-up. */
  init(): Promise<void>;
  current(): Promise<{ hash: string; text: string }>;
  propose(token: string, text: string, note: string): Promise<GovernanceResult<ManifestProposal>>;
  list(token: string): Promise<GovernanceResult<{ proposals: readonly ManifestProposal[]; versions: readonly ManifestVersion[]; current: string }>>;
  decide(token: string, id: string, verdict: 'approve' | 'reject', reason?: string): Promise<GovernanceResult<ManifestProposal>>;
  rollback(token: string, hash: string): Promise<GovernanceResult<ManifestVersion>>;
  /** The text of a version or proposal, by hash, for review. */
  text(token: string, hash: string): Promise<GovernanceResult<string>>;
}

export interface GovernanceDeps {
  readonly engine: Engine;
  readonly auth: AuthAdapter;
  readonly store: Store;
  /** The text the proxy booted with. */
  readonly initialText: string;
  /** The tenants whose audit chains also record each applied change. */
  readonly tenants?: () => readonly string[] | Promise<readonly string[]>;
  /** Extra checks on a proposal, e.g. the manifest against the backend's OpenAPI: returns problems. */
  readonly check?: (m: Manifest) => readonly string[];
  readonly surface?: string;
  readonly clock?: () => number;
}

const NOTE_MAX = 500;
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-f0-9-]{36}$/;

/** Folds the governance chain into proposals and applied versions. */
export function foldGovernance(entries: readonly AuditEntry[], initialHash: string): { proposals: ManifestProposal[]; versions: ManifestVersion[] } {
  const proposals = new Map<string, ManifestProposal>();
  const versions: ManifestVersion[] = [{ hash: initialHash, at: '', by: 'boot', via: 'initial' }];
  for (const e of entries) {
    const c = e.context as Record<string, unknown>;
    if (e.kind === 'manifest.proposal' && typeof c.id === 'string' && typeof c.base === 'string' && e.snapshot !== undefined) {
      proposals.set(c.id, {
        id: c.id, hash: e.snapshot, base: c.base, note: typeof c.note === 'string' ? c.note : '',
        changes: Array.isArray(c.changes) ? (c.changes as unknown as ManifestChange[]) : [],
        proposedBy: e.actor.userId, proposedAt: e.at, status: 'pending',
      });
    } else if (e.kind === 'manifest.decision' && typeof c.id === 'string' && (e.outcome === 'approved' || e.outcome === 'rejected')) {
      const p = proposals.get(c.id);
      if (p === undefined || p.status !== 'pending') continue;
      const decided = { ...p, status: e.outcome === 'approved' ? 'applied' as const : 'rejected' as const, decidedBy: e.actor.userId, decidedAt: e.at, ...(e.reason === undefined ? {} : { reason: e.reason }) };
      proposals.set(c.id, decided);
      if (decided.status === 'applied') versions.push({ hash: p.hash, at: e.at, by: e.actor.userId, via: 'approved', proposalId: p.id });
    } else if (e.kind === 'manifest.rollback' && typeof c.to === 'string') {
      versions.push({ hash: c.to, at: e.at, by: e.actor.userId, via: 'rollback' });
    }
  }
  return { proposals: [...proposals.values()].reverse(), versions: versions.reverse() };
}

export function createManifestGovernance(d: GovernanceDeps): ManifestGovernance {
  const now = d.clock ?? Date.now;
  const surface = d.surface ?? 'admin';
  const initialHash = sha256({ manifest: d.initialText });
  const iso = () => new Date(now()).toISOString();
  const state = async () => foldGovernance(await d.store.listAudit(GOVERNANCE_CHAIN), initialHash);
  const currentHash = () => d.engine.manifestHash() ?? initialHash;

  const textOf = async (hash: string): Promise<string | undefined> => {
    if (hash === initialHash) return d.initialText;
    const snap = (await d.store.getSnapshot(hash)) as { manifest?: unknown } | undefined;
    return typeof snap?.manifest === 'string' && sha256({ manifest: snap.manifest }) === hash ? snap.manifest : undefined;
  };

  const who = async (token: string, permission: string): Promise<{ ok: true; p: Principal } | { ok: false; status: 401 | 403; reason: string }> => {
    let p: Principal;
    try {
      p = await d.auth.verify(token);
    } catch (e) {
      if (e instanceof AuthError) return { ok: false, status: 401, reason: 'Sign in again.' };
      throw e;
    }
    const r = await d.auth.check(p, permission);
    return r.allow ? { ok: true, p } : { ok: false, status: 403, reason: r.reason ?? `You need ${permission}.` };
  };
  const either = async (token: string) => {
    const a = await who(token, PERMISSION_APPROVE);
    return a.ok ? a : who(token, PERMISSION_PROPOSE);
  };

  const log = (p: Principal, kind: string, outcome: 'pending_approval' | 'approved' | 'rejected' | 'refused' | 'updated', context: Record<string, Json>, extra: { snapshot?: string; reason?: string } = {}) =>
    d.store.appendAudit({
      tenantId: GOVERNANCE_CHAIN, at: iso(), actor: { userId: p.userId, roles: [...p.roles] }, kind, widget: '*',
      outcome, rule: `governance:${kind}`, context, surface, ...extra,
    });

  const applyText = async (p: Principal, text: string) =>
    d.engine.updateManifest(loadManifest(text), { text, actor: { userId: p.userId, roles: [...p.roles] }, surface, tenants: [...((await d.tenants?.()) ?? [])] });

  return {
    async init() {
      await d.store.putSnapshot(initialHash, { manifest: d.initialText });
      const latest = (await state()).versions[0];
      if (latest !== undefined && latest.hash !== currentHash()) await d.engine.adoptManifest(latest.hash);
    },

    async current() {
      const hash = currentHash();
      return { hash, text: (await textOf(hash)) ?? '' };
    },

    async propose(token, text, note) {
      const a = await who(token, PERMISSION_PROPOSE);
      if (!a.ok) return a;
      if (note.length > NOTE_MAX) return { ok: false, status: 400, reason: `Keep the note under ${String(NOTE_MAX)} characters.` };
      let next: Manifest;
      try {
        next = loadManifest(text);
      } catch (e) {
        if (e instanceof ManifestError) return { ok: false, status: 422, reason: 'The manifest is not valid.', problems: e.message.split('\n') };
        throw e;
      }
      const problems = d.check?.(next) ?? [];
      if (problems.length > 0) return { ok: false, status: 422, reason: 'The manifest does not match the backend.', problems };
      const base = currentHash();
      const baseText = await textOf(base);
      const changes = baseText === undefined ? [] : diffManifests(loadManifest(baseText), next);
      if (changes.length === 0) return { ok: false, status: 422, reason: 'This is the version already in force.' };
      const hash = sha256({ manifest: text });
      await d.store.putSnapshot(hash, { manifest: text });
      const id = randomUUID();
      const e = await log(a.p, 'manifest.proposal', 'pending_approval', { id, base, note, changes: changes.slice(0, 100) as unknown as Json }, { snapshot: hash });
      return { ok: true, value: { id, hash, base, note, changes, proposedBy: a.p.userId, proposedAt: e.at, status: 'pending' } };
    },

    async list(token) {
      const a = await either(token);
      if (!a.ok) return a;
      const s = await state();
      return { ok: true, value: { ...s, current: currentHash() } };
    },

    async decide(token, id, verdict, reason) {
      const a = await who(token, PERMISSION_APPROVE);
      if (!a.ok) return a;
      if (!ID.test(id)) return { ok: false, status: 404, reason: 'No such proposal.' };
      const p = (await state()).proposals.find((x) => x.id === id);
      if (p === undefined) return { ok: false, status: 404, reason: 'No such proposal.' };
      if (p.status !== 'pending') return { ok: false, status: 409, reason: `This proposal is already ${p.status}.` };
      const refuse = async (status: 403 | 409, why: string, rule: string) => {
        await log(a.p, 'manifest.decision', 'refused', { id, rule }, { reason: why });
        return { ok: false as const, status, reason: why };
      };
      if (verdict === 'approve' && p.proposedBy === a.p.userId) return refuse(403, 'Someone else has to approve a change you proposed.', 'four-eyes');
      if (verdict === 'approve' && p.base !== currentHash()) return refuse(409, 'The manifest changed since this was proposed. Propose it again against the current version.', 'stale');
      // One decision per proposal, also across proxy instances.
      if (!(await d.store.consumeCapability(`manifest-decision:${id}`, Math.floor(now() / 1000) + 10 * 365 * 24 * 3600))) return { ok: false, status: 409, reason: 'This proposal was just decided by someone else.' };
      if (verdict === 'approve') {
        const text = await textOf(p.hash);
        if (text === undefined) return { ok: false, status: 409, reason: 'The proposed text is missing or was altered in storage, so it is not applied.' };
        await applyText(a.p, text);
      }
      const e = await log(a.p, 'manifest.decision', verdict === 'approve' ? 'approved' : 'rejected', { id, hash: p.hash }, reason === undefined || reason === '' ? {} : { reason: reason.slice(0, NOTE_MAX) });
      return { ok: true, value: { ...p, status: verdict === 'approve' ? 'applied' : 'rejected', decidedBy: a.p.userId, decidedAt: e.at, ...(e.reason === undefined ? {} : { reason: e.reason }) } };
    },

    async rollback(token, hash) {
      const a = await who(token, PERMISSION_APPROVE);
      if (!a.ok) return a;
      if (!HASH.test(hash)) return { ok: false, status: 404, reason: 'No such version.' };
      const from = currentHash();
      if (hash === from) return { ok: false, status: 409, reason: 'This version is already in force.' };
      if (!(await state()).versions.some((v) => v.hash === hash)) return { ok: false, status: 404, reason: 'Only a version that was in force before can be restored.' };
      const text = await textOf(hash);
      if (text === undefined) return { ok: false, status: 409, reason: 'That version is missing or was altered in storage, so it is not restored.' };
      await applyText(a.p, text);
      const e = await log(a.p, 'manifest.rollback', 'updated', { to: hash, from });
      return { ok: true, value: { hash, at: e.at, by: a.p.userId, via: 'rollback' } };
    },

    async text(token, hash) {
      const a = await either(token);
      if (!a.ok) return a;
      if (!HASH.test(hash)) return { ok: false, status: 404, reason: 'No such version.' };
      const t = await textOf(hash);
      return t === undefined ? { ok: false, status: 404, reason: 'No such version.' } : { ok: true, value: t };
    },
  };
}
