// The enforcement engine: the Render Gate, the Action Gate and approvals, over the company's own stack
// (adapters) and the mapping manifest. Pure with respect to transport: HTTP and MCP sit on top.
import { randomUUID } from 'node:crypto';
import { MASK, CONTRACT_VERSION, type ActionOutcome, type UiAction, type UiField, type UiInput, type UiPayload, type UiRow, type Value } from '@facet/contract';
import { AuthError, BackendError, type AuthAdapter, type BackendAdapter, type FlagsAdapter, type Principal } from '@facet/adapters';
import { allHold, diffManifests, loadManifest, isDelegate, pickFields, readField, readPath, usesInput, type AccessOwner, type ActionSpec, type Manifest, type ManifestChange, type Requires, type Rule, type Scope, type WidgetSpec } from '@facet/manifest';
import { canDecide, requestHash, signApproval, verifyApproval, type Approval } from './approvals';
import { sha256, verifyChain, type AuditEntry, type AuditEvent, type ChainVerdict } from './audit';
import type { Json } from './canonical';
import { CapabilityError, issueCapability, verifyCapability } from './capability';
import type { SigningKeys } from './keys';
import type { Store } from './store';
import { createLocalChangeBus, type ChangeBus, type ChangeEvent, type ChangeReason } from './changes';
import { createLimiter, type LimitSettings } from './limits';
import { stricterAgents, type TenantActionRules, type TenantRules, type TenantRulesSource } from './tenant-rules';

export interface EngineDeps {
  readonly manifest: Manifest;
  /** The manifest's source text, so the version in force has a hash from the start. */
  readonly manifestText?: string;
  readonly auth: AuthAdapter;
  readonly flags: FlagsAdapter;
  readonly backend: BackendAdapter;
  readonly keys: SigningKeys;
  readonly store: Store;
  readonly clock?: () => number;
  /** Carries changes to every proxy instance. Default: this instance only. */
  readonly changes?: ChangeBus;
  /** Called when a change could not be published or applied. */
  readonly onError?: (err: unknown) => void;
  /** Budgets per organisation and per person. Default: none. */
  readonly limits?: LimitSettings;
  /** Rules each customer organisation adds; they can only narrow the manifest. Default: none. */
  readonly tenantRules?: TenantRulesSource;
}

export interface Timing {
  /** Wall time inside the engine, backend calls included. */
  readonly totalMs: number;
  /** Time spent in backend calls. totalMs - backendMs is Facet's own overhead. */
  readonly backendMs: number;
}

export type RenderResult =
  | { readonly ok: true; readonly payload: UiPayload; readonly timing: Timing; readonly auditSeq: number }
  | { readonly ok: false; readonly status: 401 | 429; readonly reason: string; readonly retryAfterSeconds?: number };

export interface ActResult extends ActionOutcome {
  /** HTTP-style status for transports: 200 executed, 202 pending, 403 blocked, 422/502 failed. */
  readonly status: number;
  readonly timing?: Timing;
}

export interface ContextRequest {
  readonly token: string;
  /** The manifest's context entry. */
  readonly key: string;
  readonly params?: Readonly<Record<string, string>>;
  /** The widget whose page asks (a lifted page reads its context around that widget). */
  readonly widget?: string | undefined;
  readonly surface: string;
}

export type ContextResult =
  | { readonly ok: true; readonly status: 200; readonly data: unknown; readonly auditSeq: number }
  | { readonly ok: true; readonly status: 403 | 404 | 502; readonly reason: string; readonly auditSeq: number }
  | { readonly ok: false; readonly status: 401 | 429; readonly reason: string; readonly retryAfterSeconds?: number };

export interface RenderRequest {
  readonly token: string;
  readonly widget: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly surface: string;
}

export interface ActRequest {
  readonly token: string;
  readonly capability: string;
  readonly input: unknown;
  readonly surface: string;
  /**
   * The call came from a company widget lifted into an agent, through its own API (facet_http). It only
   * ever tightens: the action's `lifted` setting decides whether a person approves first.
   */
  readonly lifted?: boolean | undefined;
}

interface Ctx {
  readonly principal: Principal;
  readonly flags: Readonly<Record<string, boolean>>;
  readonly permissions: Map<string, { allow: boolean; reason?: string; ruleCode?: string }>;
  /** True on the Action Gate (and approvals): every answer is asked live, never from a cache. */
  readonly live: boolean;
}

/** Who the log names: the person, and the AI agent when one acted for them. */
const actorOf = (p: Principal) => ({
  userId: p.userId, roles: [...p.roles], ...(p.agent === undefined ? {} : { agent: p.agent }),
  ...(p.name === undefined ? {} : { name: p.name }), ...(p.agentName === undefined ? {} : { agentName: p.agentName }),
});
/** The surface is the token's word when an agent acts: a header cannot make an agent look like the person's own app. */
const surfaceFor = (p: Principal, claimed: string) => (p.agent === undefined ? claimed : claimed === 'mcp' ? 'mcp' : 'agent');
/** What the backend is told about a call: who, for which agent, which log entry, and the no-repeat key on writes. */
const backendCtx = (p: Pick<Principal, 'tenantId' | 'userId' | 'agent'>, requestId: string, idempotencyKey?: string) => ({
  tenantId: p.tenantId, userId: p.userId, requestId,
  ...(p.agent === undefined ? {} : { agent: p.agent }),
  ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
});
const tenantRef = (tenantId: string, widget: string, action: string, what: string) => `tenant:${tenantId}#${widget}.${action}.${what}`;
const ruleRef = (widget: string, action: string | undefined, id: string) => `manifest:${widget}${action === undefined ? '' : `.${action}`}#${id}`;

const isPlain = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
/** A plain value, or a list of them (a field through a record's lists), at most a list of lists. */
const isValue = (v: unknown): v is Value => isPlain(v) || (Array.isArray(v) && v.length <= 200 && v.every((x) => isPlain(x) || (Array.isArray(x) && x.length <= 200 && x.every(isPlain))));

/**
 * What Cordon needs of a widget's records: the fields it maps, the id, and every record value its rules read.
 * A GraphQL backend is asked for only these (see ReadOptions), so a field the manifest withholds is not even
 * fetched unless a rule reads it. The gates still decide each field.
 */
export function recordFields(w: WidgetSpec): string[] {
  const out = new Set<string>([...Object.keys(w.fields), w.recordId, ...(w.access?.match ?? []).map((m) => m.field)]);
  const fromRecord = (p: string | undefined) => { if (p?.startsWith('record.') === true) out.add(p.slice(7)); };
  for (const a of Object.values(w.actions)) {
    for (const i of Object.values(a.input)) if (typeof i.max === 'object') fromRecord(i.max.from);
    for (const r of a.rules) {
      if (isDelegate(r)) continue;
      for (const c of r.when) {
        if ('field' in c) fromRecord(c.field);
        if ('value' in c && typeof c.value === 'object' && c.value !== null && !Array.isArray(c.value)) fromRecord(c.value.from);
      }
    }
  }
  return [...out];
}

export interface Engine {
  render(req: RenderRequest): Promise<RenderResult>;
  /** A context read: only the fields the manifest lists, checked against its `requires`, logged. */
  readContext(req: ContextRequest): Promise<ContextResult>;
  act(req: ActRequest): Promise<ActResult>;
  listApprovals(token: string): Promise<{ ok: true; approvals: readonly (Approval & { canDecide: boolean })[] } | { ok: false; status: 401; reason: string }>;
  decide(token: string, approvalId: string, verdict: 'approve' | 'reject', surface: string): Promise<ActResult>;
  audit(tenantId: string): Promise<readonly AuditEntry[]>;
  verify(tenantId: string): Promise<ChainVerdict>;
  snapshot(hash: string): Promise<unknown>;
  /**
   * Swaps the manifest in place. Every later render and action, including actions on capabilities issued
   * before the change, is checked against the new one. The change and the full new text are written to
   * each listed tenant's audit chain.
   */
  updateManifest(next: Manifest, change: ManifestUpdate): Promise<{ hash: string; changes: ManifestChange[] }>;
  /** Something that decides what people see changed (flags, policy, manifest): open screens should re-render. */
  notifyChange(reason: ChangeReason, tenantId?: string): void;
  /** The change counter for the token's tenant: a client re-renders when it moves. */
  changeVersion(token: string): Promise<{ ok: true; tenantId: string; version: number } | { ok: false; status: 401 }>;
  onChange(listener: (e: ChangeEvent) => void): () => void;
  /** The hash of the manifest in force (of its text), when known. */
  manifestHash(): string | undefined;
  /** The manifest in force. */
  currentManifest(): Manifest;
  /** The public keys this instance signs and verifies with. */
  jwks(): { readonly keys: readonly unknown[] };
  /**
   * Takes on a manifest already recorded elsewhere (its snapshot), without writing to the audit log:
   * at start-up, and when another instance applied it.
   */
  adoptManifest(hash: string): Promise<void>;
}


export interface ManifestUpdate {
  /** The new manifest's source text: hashed and kept as the audit snapshot. */
  readonly text: string;
  readonly actor: { readonly userId: string; readonly roles: readonly string[] };
  readonly surface: string;
  /** The tenants whose audit chains record the change. */
  readonly tenants: readonly string[];
}

export function createEngine(d: EngineDeps): Engine {
  const now = d.clock ?? Date.now;
  const limiter = d.limits === undefined ? undefined : createLimiter(d.limits, now);
  let manifest = d.manifest;
  let manifestHash: string | undefined = d.manifestText === undefined ? undefined : sha256({ manifest: d.manifestText });
  // Change feed: a global counter plus one per tenant, so a tenant's version moves on its own and on global changes.
  let globalVersion = 0;
  const tenantVersion = new Map<string, number>();
  const changeListeners = new Set<(e: ChangeEvent) => void>();
  const bus = d.changes ?? createLocalChangeBus();
  const reportError = d.onError ?? (() => undefined);
  const apply = (e: ChangeEvent) => {
    if (e.tenantId === undefined) globalVersion += 1;
    else tenantVersion.set(e.tenantId, (tenantVersion.get(e.tenantId) ?? 0) + 1);
    for (const l of changeListeners) l(e);
  };
  // Events from the bus, this instance's own included. A manifest edited on another instance is loaded
  // from the snapshot it wrote, so every instance enforces the same one.
  const loadSnapshot = async (wanted: string): Promise<void> => {
    if (wanted === manifestHash) return;
    const snap = await d.store.getSnapshot(wanted);
    const text = (snap as { manifest?: unknown } | undefined)?.manifest;
    if (typeof text !== 'string' || sha256({ manifest: text }) !== wanted) throw new Error(`manifest snapshot ${wanted.slice(0, 12)} is missing or does not match its hash`);
    manifest = loadManifest(text);
    manifestHash = wanted;
  };
  // Manifest loads run one after another, so the last edit published is the one that stays.
  let manifestLoads: Promise<void> = Promise.resolve();
  const queueLoad = (wanted: string) => (manifestLoads = manifestLoads.catch(() => undefined).then(() => loadSnapshot(wanted)));
  bus.subscribe((e) => {
    if (e.reason !== 'manifest' || e.manifestHash === undefined || e.manifestHash === manifestHash) {
      apply(e);
      return;
    }
    queueLoad(e.manifestHash).then(() => apply(e)).catch(reportError);
  });
  const notifyChange = (reason: ChangeReason, tenantId?: string, manifestHashNow?: string) => {
    const e: ChangeEvent = { reason, ...(tenantId === undefined ? {} : { tenantId }), ...(manifestHashNow === undefined ? {} : { manifestHash: manifestHashNow }) };
    bus.publish(e).catch((err: unknown) => {
      // The bus is down: this instance still re-renders its own screens.
      reportError(err);
      apply(e);
    });
  };
  // Every instance reads the flag source itself, so flag changes stay local.
  d.flags.onChange?.(() => apply({ reason: 'flags' }));
  const iso = () => new Date(now()).toISOString();

  const principalOf = async (token: string): Promise<Principal | undefined> => {
    try {
      return await d.auth.verify(token);
    } catch (e) {
      if (e instanceof AuthError) return undefined;
      throw e;
    }
  };

  /**
   * Context: roles from the IdP/policy engine, flags from the flag service, permissions on demand. The
   * Render Gate (live false) may be answered from a short cache; the Action Gate (live true) never is.
   */
  const contextOf = async (principal: Principal, live: boolean): Promise<Ctx> => ({
    principal,
    flags: await d.flags.evaluate({ tenantId: principal.tenantId, userId: principal.userId, roles: principal.roles }, manifest.flags, { bypassCache: live }),
    permissions: new Map(),
    live,
  });

  const permission = async (ctx: Ctx, p: string) => {
    const hit = ctx.permissions.get(p);
    if (hit !== undefined) return hit;
    const r = await d.auth.check(ctx.principal, p, undefined, { bypassCache: ctx.live });
    const v = { allow: r.allow, ...(r.reason === undefined ? {} : { reason: r.reason }), ...(r.ruleCode === undefined ? {} : { ruleCode: r.ruleCode }) };
    ctx.permissions.set(p, v);
    return v;
  };

  /** Checks a `requires` block. The first failing signal names the rule. */
  const meets = async (req: Requires, ctx: Ctx): Promise<{ ok: true } | { ok: false; rule: string; reason: string }> => {
    if (req.flag !== undefined && ctx.flags[req.flag] !== true) return { ok: false, rule: `flag:${req.flag}`, reason: 'This feature is not enabled for your organisation.' };
    if (req.roles !== undefined && !req.roles.some((r) => ctx.principal.roles.includes(r))) return { ok: false, rule: 'roles', reason: `Only ${req.roles.join(' or ')} may use this.` };
    if (req.permission !== undefined) {
      const p = await permission(ctx, req.permission);
      if (!p.allow) return { ok: false, rule: p.ruleCode === undefined ? `permission:${req.permission}` : `policy:${p.ruleCode}`, reason: p.reason ?? 'You do not have permission.' };
    }
    return { ok: true };
  };

  const scopeOf = (ctx: Ctx, record: unknown, input?: Readonly<Record<string, unknown>>): Scope => ({
    flags: ctx.flags,
    record,
    user: { roles: ctx.principal.roles, ...ctx.principal.attributes },
    ...(input === undefined ? {} : { input }),
  });

  // ---------------- Record access ----------------
  // The backend may be called with a credential that reaches every customer's records (a service key, client
  // credentials). `requires` says this person may use the widget; `access` says which records are theirs, and
  // Cordon checks it itself on every read and again, live, before every action (see AccessSpec).

  /** The person's own value an access rule compares with: their tenant, their user id, or an attribute. */
  const ownValue = (p: Pick<Principal, 'tenantId' | 'userId' | 'attributes'>, is: AccessOwner): string | undefined => {
    const v = is === 'tenant' ? p.tenantId : is === 'user' ? p.userId : p.attributes[is.slice('attributes.'.length)];
    return typeof v === 'string' && v !== '' ? v : undefined;
  };
  const accessRef = (widget: string, what: string) => `manifest:${widget}#access.${what}`;

  /** Can this person reach this record? A missing field, a missing value or a policy error never passes. */
  const reaches = async (widget: string, w: WidgetSpec, p: Principal, rec: unknown, id: string, live: boolean): Promise<{ ok: true } | { ok: false; rule: string }> => {
    const acc = w.access;
    if (acc === undefined) return { ok: true };
    for (const m of acc.match ?? []) {
      const want = ownValue(p, m.is);
      const got = readField(rec, m.field);
      if (want === undefined || (typeof got !== 'string' && typeof got !== 'number') || String(got) !== want) return { ok: false, rule: accessRef(widget, `match.${m.field}`) };
    }
    if (acc.permission !== undefined) {
      let r;
      try {
        r = await d.auth.check(p, acc.permission, { type: widget, id }, { bypassCache: live });
      } catch {
        return { ok: false, rule: accessRef(widget, 'permission:error') };
      }
      if (!r.allow) return { ok: false, rule: r.ruleCode === undefined ? `permission:${acc.permission}` : `policy:${r.ruleCode}` };
    }
    return { ok: true };
  };

  /** The widget's parameters this person may ask with: their own value filled in, any other refused. */
  const scopedParams = (widget: string, w: WidgetSpec, p: Principal, params: Record<string, string>): { ok: true } | { ok: false; rule: string } => {
    for (const [name, is] of Object.entries(w.access?.params ?? {})) {
      const want = ownValue(p, is);
      if (want === undefined || (params[name] !== undefined && params[name] !== want)) return { ok: false, rule: accessRef(widget, `params.${name}`) };
      params[name] = want;
    }
    return { ok: true };
  };

  const contextJson = (ctx: Ctx, extra: Record<string, Json> = {}): Record<string, Json> => ({
    roles: [...ctx.principal.roles],
    flags: { ...ctx.flags },
    permissions: Object.fromEntries([...ctx.permissions].map(([k, v]) => [k, v.allow])),
    ...extra,
  });

  const audit = (e: Omit<AuditEvent, 'at'>) => d.store.appendAudit({ ...e, at: iso() });

  // ---------------- Context reads ----------------

  async function readContext(req: ContextRequest): Promise<ContextResult> {
    const principal = await principalOf(req.token);
    if (principal === undefined) return { ok: false, status: 401, reason: 'Sign in again.' };
    const budget = limiter?.take('render', principal.tenantId, principal.userId);
    if (budget !== undefined && !budget.ok) return { ok: false, status: 429, reason: budget.reason, retryAfterSeconds: budget.retryAfterSeconds };
    const ctx = await contextOf(principal, false);
    const requestId = randomUUID();
    const c = Object.hasOwn(manifest.context, req.key) ? manifest.context[req.key] : undefined;
    const log = async (outcome: 'viewed' | 'unavailable', rule: string, extra: Record<string, Json>, reason?: string, snapshot?: string) => (await audit({
      tenantId: principal.tenantId, actor: actorOf(principal), kind: 'context', widget: `context:${req.key}`, renderId: requestId, outcome, rule,
      surface: surfaceFor(principal, req.surface), context: contextJson(ctx, { ...extra, ...(req.widget === undefined ? {} : { from: req.widget }) }),
      ...(reason === undefined ? {} : { reason }), ...(snapshot === undefined ? {} : { snapshot }),
    })).seq;
    const refuse = async (status: 403 | 404 | 502, rule: string, reason: string): Promise<ContextResult> => ({ ok: true, status, reason, auditSeq: await log('unavailable', rule, {}, reason) });
    if (c === undefined) return refuse(404, 'manifest:unknown-context', 'Not in the manifest.');
    if (c.widgets !== undefined && (req.widget === undefined || !c.widgets.includes(req.widget))) return refuse(403, `manifest:context.${req.key}#widgets`, 'This page cannot read it.');
    const gate = await meets(c.requires, ctx);
    if (!gate.ok) return refuse(403, gate.rule, gate.reason);
    const params: Record<string, string> = Object.fromEntries(c.source.params.filter((p) => typeof req.params?.[p] === 'string').map((p) => [p, String(req.params?.[p]).slice(0, 200)]));
    for (const [name, is] of Object.entries(c.access?.params ?? {})) {
      const want = ownValue(principal, is);
      if (want === undefined || (params[name] !== undefined && params[name] !== want)) return refuse(403, `manifest:context.${req.key}#access.params.${name}`, 'This is not available to you.');
      params[name] = want;
    }
    let raw: unknown;
    try {
      raw = await d.backend.read(c.source.op, params, backendCtx(principal, requestId), { fields: c.fields });
    } catch (e) {
      if (e instanceof BackendError && e.code === 'not_found') return refuse(404, 'backend:not-found', 'Not found.');
      return refuse(502, 'backend:unavailable', 'The service is unavailable right now.');
    }
    // Only the listed fields leave the proxy; what was sent is kept beside the log, as for a render.
    const data = pickFields(Array.isArray(raw) ? raw.slice(0, 500) : raw, c.fields);
    const hash = sha256({ context: req.key, data: data as Json });
    await d.store.putSnapshot(hash, { context: req.key, data });
    return { ok: true, status: 200, data, auditSeq: await log('viewed', `manifest:context.${req.key}`, { fields: c.fields.length }, undefined, hash) };
  }

  // ---------------- Render Gate ----------------

  const unavailable = (widget: string, title: string, renderId: string, reason: string): UiPayload => ({ version: CONTRACT_VERSION, renderId, widget, kind: 'unavailable', title, reason });

  async function render(req: RenderRequest): Promise<RenderResult> {
    const t0 = performance.now();
    let backendMs = 0;
    const principal = await principalOf(req.token);
    if (principal === undefined) return { ok: false, status: 401, reason: 'Sign in again.' };
    const budget = limiter?.take('render', principal.tenantId, principal.userId);
    if (budget !== undefined && !budget.ok) return { ok: false, status: 429, reason: budget.reason, retryAfterSeconds: budget.retryAfterSeconds };
    const ctx = await contextOf(principal, false);
    const tr: TenantRules | undefined = await d.tenantRules?.get(principal.tenantId);
    const renderId = randomUUID();
    const actor = actorOf(principal);
    const w: WidgetSpec | undefined = Object.hasOwn(manifest.widgets, req.widget) ? manifest.widgets[req.widget] : undefined;

    const finish = async (payload: UiPayload, outcome: 'rendered' | 'unavailable', rule: string, extra: Record<string, Json>, reason?: string): Promise<RenderResult> => {
      const snapshot = { ...payload, ...(payload.kind === 'unavailable' ? {} : { rows: payload.rows.map((r) => ({ ...r, actions: r.actions.map((a) => ({ ...a, capability: `jti:${capabilityIds.get(a.capability) ?? '?'}` })) })) }) };
      const hash = sha256(snapshot);
      await d.store.putSnapshot(hash, snapshot);
      const entry = await audit({
        tenantId: principal.tenantId, actor, kind: 'render', widget: req.widget, renderId, outcome, rule, surface: surfaceFor(principal, req.surface),
        context: contextJson(ctx, extra), snapshot: hash, ...(reason === undefined ? {} : { reason }),
      });
      return { ok: true, payload, auditSeq: entry.seq, timing: { totalMs: performance.now() - t0, backendMs } };
    };
    const capabilityIds = new Map<string, string>();

    if (w === undefined) return finish(unavailable(req.widget, req.widget, renderId, 'This widget is not available.'), 'unavailable', 'manifest:unknown-widget', {}, 'Not in the manifest.');
    const gate = await meets(w.requires, ctx);
    if (!gate.ok) return finish(unavailable(req.widget, w.title, renderId, gate.reason), 'unavailable', gate.rule, {}, gate.reason);

    const params: Record<string, string> = Object.fromEntries(w.source.params.filter((p) => typeof req.params?.[p] === 'string').map((p) => [p, String(req.params?.[p]).slice(0, 200)]));
    // Asking for another organisation's (or person's) list is refused before the backend is called.
    const scoped = scopedParams(req.widget, w, principal, params);
    if (!scoped.ok) return finish(unavailable(req.widget, w.title, renderId, 'This is not available to you.'), 'unavailable', scoped.rule, { params }, 'Asked for records outside this person\'s own.');
    let data: unknown;
    const tb = performance.now();
    try {
      data = await d.backend.read(w.source.op, params, backendCtx(principal, renderId), { fields: recordFields(w) });
      if (w.source.items !== undefined) data = readPath(data, w.source.items) ?? [];
    } catch (e) {
      backendMs += performance.now() - tb;
      if (e instanceof BackendError && e.code === 'not_found') return finish(unavailable(req.widget, w.title, renderId, 'Nothing found.'), 'unavailable', 'backend:not-found', {}, 'Not found.');
      return finish(unavailable(req.widget, w.title, renderId, 'The service is unavailable right now.'), 'unavailable', 'backend:unavailable', {}, 'Backend error.');
    }
    backendMs += performance.now() - tb;
    const fetched = (Array.isArray(data) ? data : [data]).filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null).slice(0, 200);
    // Only the records this person may reach; the rest never leave the proxy and are counted in the log.
    const verdicts = await Promise.all(fetched.map((rec) => {
      const idv = readPath(rec, w.recordId);
      return reaches(req.widget, w, principal, rec, typeof idv === 'string' || typeof idv === 'number' ? String(idv) : '', false);
    }));
    const records = fetched.filter((_r, i) => verdicts[i]?.ok === true);
    const outOfReach = fetched.length - records.length;
    const firstRefusal = verdicts.find((v): v is { ok: false; rule: string } => !v.ok);
    if (w.kind === 'detail' && fetched.length > 0 && records.length === 0) {
      return finish(unavailable(req.widget, w.title, renderId, 'Nothing found.'), 'unavailable', firstRefusal?.rule ?? accessRef(req.widget, 'record'), { recordsOutOfReach: outOfReach }, 'The record is not one this person may reach.');
    }

    // Fields: clear, masked or hidden for this viewer. Anything the manifest does not list is dropped.
    const treatments: Record<string, 'clear' | 'masked' | 'hidden'> = {};
    for (const [k, f] of Object.entries(w.fields)) {
      treatments[k] = f.show === undefined || f.show.roles.some((r) => principal.roles.includes(r)) ? 'clear' : f.otherwise === 'mask' ? 'masked' : 'hidden';
      // The organisation may hide more, never show more.
      if (tr?.hide.includes(`${req.widget}.${k}`) === true) treatments[k] = 'hidden';
    }
    const fields: UiField[] = Object.entries(w.fields).filter(([k]) => treatments[k] !== 'hidden').map(([k, f]) => ({
      key: k, label: f.label, treatment: treatments[k] === 'masked' ? 'masked' : 'clear', format: f.format, toModel: f.toModel,
    }));

    // Actions: decided once per action for this viewer, then per record.
    const offered: Record<string, Json> = {};
    const notices: string[] = [];
    const usable: [string, ActionSpec][] = [];
    for (const [aid, a] of Object.entries(w.actions)) {
      if (tr?.actions[`${req.widget}.${aid}`]?.off === true) {
        offered[aid] = { offered: false, rule: tenantRef(principal.tenantId, req.widget, aid, 'off') };
        notices.push(`${a.label} is turned off for your organisation.`);
        continue;
      }
      const g = await meets(a.requires, ctx);
      if (g.ok) usable.push([aid, a]);
      else {
        offered[aid] = { offered: false, rule: g.rule };
        notices.push(`${a.label} is not available: ${g.reason}`);
      }
    }

    const rows: UiRow[] = [];
    for (const rec of records) {
      const idValue = readPath(rec, w.recordId);
      if (typeof idValue !== 'string' && typeof idValue !== 'number') continue;
      const id = String(idValue);
      const values: Record<string, Value> = {};
      for (const k of Object.keys(w.fields)) {
        const t = treatments[k];
        if (t === 'hidden') continue;
        // A key into what the record holds (`address.city`, `zones[].name`) passes only the plain values it names.
        const v = /[.[]/.test(k) ? readField(rec, k) : readPath(rec, k);
        const val = isValue(v) ? v : v === undefined ? null : JSON.stringify(v);
        values[k] = t === 'masked' ? (val === null || val === '' ? null : MASK) : val;
      }
      const actions: UiAction[] = [];
      for (const [aid, a] of usable) {
        const own: TenantActionRules | undefined = tr?.actions[`${req.widget}.${aid}`];
        if (principal.agent !== undefined && stricterAgents(a.agents, own?.agents) === 'never') {
          offered[aid] = { offered: false, rule: ruleRef(req.widget, aid, 'agents') };
          continue;
        }
        const scope = scopeOf(ctx, rec);
        const blockedNow = a.rules.find((r) => !isDelegate(r) && r.decision === 'block' && !r.when.some(usesInput) && allHold(r.when, scope));
        if (blockedNow !== undefined) continue;
        const notes = a.rules
          .filter((r): r is Extract<Rule, { when: unknown }> => !isDelegate(r) && r.decision === 'approval' && allHold(r.when.filter((c) => !usesInput(c)), scope))
          .map((r) => r.reason);
        if (own?.approvalAbove !== undefined) notes.push(`In your organisation, ${a.label} over ${String(own.approvalAbove.above)} needs approval.`);
        const inputs: UiInput[] = Object.entries(a.input).map(([name, s]) => {
          const max = typeof s.max === 'number' ? s.max : s.max === undefined ? undefined : readPath({ record: rec }, s.max.from);
          return {
            name, label: s.label, type: s.type, required: s.required,
            ...(s.min === undefined ? {} : { min: s.min }),
            ...(typeof max === 'number' ? { max } : {}),
            ...(s.maxLength === undefined ? {} : { maxLength: s.maxLength }),
            ...(s.options === undefined ? {} : { options: [...s.options] }),
          };
        });
        const { token, capability } = await issueCapability(d.keys, { tenantId: principal.tenantId, userId: principal.userId, widget: req.widget, action: aid, recordId: id, renderId, ...(principal.agent === undefined ? {} : { agent: principal.agent }), ...(Object.keys(params).length === 0 ? {} : { scope: params }) }, now());
        capabilityIds.set(token, capability.jti);
        actions.push({ id: aid, label: a.label, capability: token, expiresAt: new Date(capability.expiresAt * 1000).toISOString(), inputs, notes });
        offered[aid] = { offered: true };
      }
      rows.push({ id, values, actions });
    }
    const hidden = Object.entries(treatments).filter(([, t]) => t === 'hidden').map(([k]) => w.fields[k]?.label ?? k);
    const masked = Object.entries(treatments).filter(([, t]) => t === 'masked').map(([k]) => w.fields[k]?.label ?? k);
    if (hidden.length > 0) notices.unshift(`Hidden for your role: ${hidden.join(', ')}.`);
    if (masked.length > 0) notices.unshift(`Masked for your role: ${masked.join(', ')}.`);

    const payload: UiPayload = { version: CONTRACT_VERSION, renderId, widget: req.widget, kind: w.kind, title: w.title, fields, rows, notices };
    return finish(payload, 'rendered', ruleRef(req.widget, undefined, 'render'), { fields: { ...treatments }, actions: offered, rows: rows.length, params, ...(outOfReach === 0 ? {} : { recordsOutOfReach: outOfReach }) });
  }

  // ---------------- Action Gate ----------------

  const blocked = (rule: string, reason: string, status = 403): ActResult => ({ outcome: 'blocked', rule, reason, status });

  function validateInput(a: ActionSpec, raw: unknown): { ok: true; input: Record<string, string | number | boolean> } | { ok: false; rule: string; reason: string } {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, rule: 'input:invalid', reason: 'The input must be an object.' };
    const input: Record<string, string | number | boolean> = {};
    for (const k of Object.keys(raw)) if (!Object.hasOwn(a.input, k)) return { ok: false, rule: 'input:unknown-field', reason: `"${k.slice(0, 40)}" is not an input of this action.` };
    for (const [k, s] of Object.entries(a.input)) {
      const v = (raw as Record<string, unknown>)[k];
      if (v === undefined || v === '') {
        if (s.required) return { ok: false, rule: 'input:missing', reason: `${s.label} is required.` };
        continue;
      }
      if (s.type === 'number') {
        if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, rule: 'input:invalid', reason: `${s.label} must be a number.` };
        if (s.min !== undefined && v < s.min) return { ok: false, rule: 'input:min', reason: `${s.label} must be at least ${String(s.min)}.` };
        if (typeof s.max === 'number' && v > s.max) return { ok: false, rule: 'input:max', reason: `${s.label} must be at most ${String(s.max)}.` };
        input[k] = v;
      } else if (s.type === 'boolean') {
        if (typeof v !== 'boolean') return { ok: false, rule: 'input:invalid', reason: `${s.label} must be yes or no.` };
        input[k] = v;
      } else if (s.type === 'choice') {
        if (typeof v !== 'string' || !(s.options ?? []).includes(v)) return { ok: false, rule: 'input:not-an-option', reason: `${s.label} must be one of the listed options.` };
        input[k] = v;
      } else {
        if (typeof v !== 'string') return { ok: false, rule: 'input:invalid', reason: `${s.label} must be text.` };
        if (s.maxLength !== undefined && v.length > s.maxLength) return { ok: false, rule: 'input:max-length', reason: `${s.label} is too long.` };
        input[k] = v;
      }
    }
    return { ok: true, input };
  }

  type Verdict = { decision: 'allow' | 'approval' | 'block'; rule: string; reason: string; approvers: readonly string[] };

  /** Rules in order, first match wins; a delegate rule matches when the backend answers anything but allow. */
  async function decideRules(widget: string, aid: string, a: ActionSpec, ctx: Ctx, record: unknown, input: Readonly<Record<string, unknown>>, timing: { backendMs: number }, where?: Readonly<Record<string, string>>): Promise<Verdict> {
    const scope = scopeOf(ctx, record, input);
    for (const r of a.rules) {
      if (isDelegate(r)) {
        const tb = performance.now();
        let answer: unknown;
        try {
          // As for the write itself: where the record lives, the form's values, and the record's own id last.
          answer = await d.backend.read(r.delegate.op, { ...where, ...Object.fromEntries(Object.entries(input).map(([k, v]) => [k, String(v)])), id: String(readPath(record, manifest.widgets[widget]?.recordId ?? 'id')) }, { tenantId: ctx.principal.tenantId, userId: ctx.principal.userId });
        } catch {
          return { decision: 'block', rule: ruleRef(widget, aid, `${r.id}:error`), reason: 'The service could not confirm this action.', approvers: [] };
        } finally {
          timing.backendMs += performance.now() - tb;
        }
        const dec = typeof answer === 'object' && answer !== null ? (answer as { decision?: unknown; reason?: unknown }) : {};
        const reason = typeof dec.reason === 'string' ? dec.reason.slice(0, 300) : 'Decided by the service.';
        if (dec.decision === 'allow') continue;
        if (dec.decision === 'approval') return { decision: 'approval', rule: ruleRef(widget, aid, r.id), reason, approvers: r.approvers ?? [] };
        return { decision: 'block', rule: ruleRef(widget, aid, r.id), reason, approvers: [] };
      }
      if (allHold(r.when, scope)) return { decision: r.decision, rule: ruleRef(widget, aid, r.id), reason: r.reason, approvers: r.approvers ?? a.approvers ?? [] };
    }
    return { decision: a.default, rule: ruleRef(widget, aid, 'default'), reason: a.default === 'allow' ? 'Allowed by policy.' : a.default === 'approval' ? 'Needs approval.' : 'Blocked by default.', approvers: a.approvers ?? [] };
  }

  /**
   * What the organisation's own rules and the agent setting make of the manifest's verdict. They only
   * ever turn an allow into an approval (or a block when nobody could approve), never the reverse.
   */
  function narrowed(widget: string, aid: string, a: ActionSpec, ruled: Verdict, own: TenantActionRules | undefined, agents: 'allow' | 'approval' | 'never', p: Principal, input: Readonly<Record<string, unknown>>, lifted = false): Verdict {
    if (ruled.decision !== 'allow') return ruled;
    const approvers = a.approvers ?? a.rules.flatMap((r) => (r.approvers === undefined ? [] : [...r.approvers]));
    const toApproval = (rule: string, reason: string): Verdict => (approvers.length > 0
      ? { decision: 'approval', rule, reason, approvers }
      : { decision: 'block', rule, reason: `${reason} Nobody is set to approve it, so it is refused.`, approvers: [] });
    const t = own?.approvalAbove;
    const n = t === undefined ? undefined : input[t.input];
    if (t !== undefined && typeof n === 'number' && n > t.above) {
      return toApproval(tenantRef(p.tenantId, widget, aid, 'approval-above'), `Your organisation sends ${a.label.toLowerCase()} over ${String(t.above)} for approval.`);
    }
    if (p.agent !== undefined && agents === 'approval') {
      return toApproval(a.agents === 'approval' ? ruleRef(widget, aid, 'agents') : tenantRef(p.tenantId, widget, aid, 'agents'), 'Done through an AI assistant, so a person approves it first.');
    }
    // A lifted widget's call cannot be told apart from one the agent's model made, so a person approves it
    // unless the manifest says this action is safe to run that way.
    if (lifted && a.lifted === 'approval') {
      return toApproval(ruleRef(widget, aid, 'lifted'), 'Done from the company\'s widget inside an AI assistant, so a person approves it first.');
    }
    return ruled;
  }

  async function act(req: ActRequest): Promise<ActResult> {
    const t0 = performance.now();
    const timing = { backendMs: 0 };
    const principal = await principalOf(req.token);
    if (principal === undefined) return blocked('auth:invalid', 'Sign in again.', 401);
    const actor = actorOf(principal);
    const ctx = await contextOf(principal, true); // live: never from a cache on the action path
    /** The capability id, once known: the backend gets it as audit_ref, so its logs and Cordon's line up. */
    const ref: { requestId?: string } = {};
    const record = async (e: Omit<AuditEvent, 'at' | 'tenantId' | 'actor' | 'kind' | 'surface' | 'context'> & { context?: Record<string, Json> }) =>
      audit({ tenantId: principal.tenantId, actor, kind: 'action', surface: surfaceFor(principal, req.surface), ...e, context: contextJson(ctx, { ...(e.context ?? {}), ...(ref.requestId === undefined ? {} : { requestId: ref.requestId }) }) });
    const deny = async (widget: string, rule: string, reason: string, extra: Partial<AuditEvent> = {}, status = 403): Promise<ActResult> => {
      await record({ widget, outcome: 'blocked', rule, reason, ...extra });
      return { ...blocked(rule, reason, status), timing: { totalMs: performance.now() - t0, backendMs: timing.backendMs } };
    };

    // A request that names an operation instead of carrying a capability never reaches the backend.
    const budget = limiter?.take('action', principal.tenantId, principal.userId);
    if (budget !== undefined && !budget.ok) return deny('-', budget.rule, budget.reason, {}, 429);
    if (req.capability === '') return deny('-', 'capability:missing', 'No capability token: Cordon only runs actions it issued a capability for.');
    let cap;
    try {
      cap = await verifyCapability(d.keys, req.capability, now());
    } catch (e) {
      const code = e instanceof CapabilityError ? e.code : 'invalid';
      return deny('-', `capability:${code}`, e instanceof CapabilityError ? e.message : 'No valid capability.');
    }
    ref.requestId = cap.jti;
    const bound = { action: cap.action, recordId: cap.recordId, renderId: cap.renderId };
    if (cap.tenantId !== principal.tenantId) return deny(cap.widget, 'capability:other-tenant', 'This action was issued to another organisation.', bound);
    if (cap.userId !== principal.userId) return deny(cap.widget, 'capability:other-user', 'This action was issued to someone else.', bound);
    // A capability works only where it was rendered: the person's own app, or the one agent it was for.
    if ((cap.agent ?? '') !== (principal.agent ?? '')) {
      return deny(cap.widget, 'capability:other-agent', principal.agent === undefined ? 'This action was issued to an AI assistant, not to you directly.' : 'This action was not issued to this AI assistant.', bound);
    }
    let firstUse: boolean;
    try {
      firstUse = await d.store.consumeCapability(cap.jti, cap.expiresAt);
    } catch {
      // Without a sure answer on single use, nothing runs (it could run twice).
      return deny(cap.widget, 'capability:unverified', 'Cordon could not check this action just now. Try again in a moment.', bound);
    }
    if (!firstUse) return deny(cap.widget, 'capability:replayed', 'This action was already used; render the widget again.', bound);

    const w = manifest.widgets[cap.widget];
    const a = w?.actions[cap.action];
    if (w === undefined || a === undefined || w.lookup === undefined) return deny(cap.widget, 'manifest:unknown-action', 'This action no longer exists.', bound);

    const own: TenantActionRules | undefined = (await d.tenantRules?.get(principal.tenantId))?.actions[`${cap.widget}.${cap.action}`];
    if (own?.off === true) return deny(cap.widget, tenantRef(principal.tenantId, cap.widget, cap.action, 'off'), 'Your organisation has turned this action off.', bound);
    const agents = stricterAgents(a.agents, own?.agents);
    if (principal.agent !== undefined && agents === 'never') {
      const by = a.agents === 'never' ? ruleRef(cap.widget, cap.action, 'agents') : tenantRef(principal.tenantId, cap.widget, cap.action, 'agents');
      return deny(cap.widget, by, 'This action is not allowed through an AI assistant. Use the company app.', bound);
    }
    const v = validateInput(a, req.input);
    if (!v.ok) return deny(cap.widget, v.rule, v.reason, bound, 422);

    // Re-check everything the Render Gate checked, against the live stack.
    for (const g of [await meets(w.requires, ctx), await meets(a.requires, ctx)]) {
      if (!g.ok) return deny(cap.widget, g.rule, g.reason, bound);
    }
    let rec: unknown;
    const tb = performance.now();
    try {
      rec = await d.backend.read(w.lookup.op, { ...cap.scope, id: cap.recordId }, backendCtx(principal, cap.jti), { fields: recordFields(w) });
      if (w.lookup.record !== undefined) rec = readPath(rec, w.lookup.record);
    } catch {
      return deny(cap.widget, 'backend:record-not-found', 'That record no longer exists.', bound, 404);
    } finally {
      timing.backendMs += performance.now() - tb;
    }
    // The record must still be this person's, asked live: the backend's credential would reach anyone's.
    const scope0 = { ...(cap.scope ?? {}) };
    const inScope = scopedParams(cap.widget, w, principal, scope0);
    if (!inScope.ok || Object.keys(scope0).some((k) => scope0[k] !== cap.scope?.[k])) return deny(cap.widget, inScope.ok ? accessRef(cap.widget, 'params') : inScope.rule, 'That record is not one you can reach.', bound);
    const reach = await reaches(cap.widget, w, principal, rec, cap.recordId, true);
    if (!reach.ok) return deny(cap.widget, reach.rule, 'That record is not one you can reach.', bound);
    const ruled = await decideRules(cap.widget, cap.action, a, ctx, rec, v.input, timing, cap.scope);
    // An agent never gets more than its person: what the rules allow, agents: approval sends to a human.
    const verdict: Verdict = narrowed(cap.widget, cap.action, a, ruled, own, agents, principal, v.input, req.lifted === true);
    const ctxExtra = { input: v.input as Record<string, Json> };
    if (verdict.decision === 'block') return deny(cap.widget, verdict.rule, verdict.reason, { ...bound, context: ctxExtra } as Partial<AuditEvent>);

    if (verdict.decision === 'approval') {
      const requestedAt = iso();
      const recordName = Object.entries(w.fields).filter(([, f]) => f.toModel).map(([k]) => (rec as Record<string, unknown> | null)?.[k]).find((x): x is string => typeof x === 'string' && x.length <= 80);
      const req0 = {
        tenantId: principal.tenantId, widget: cap.widget, action: cap.action, label: a.label, recordId: cap.recordId, ...(cap.scope === undefined ? {} : { scope: cap.scope }), ...(recordName === undefined ? {} : { recordName }), input: v.input,
        requestedBy: actor, requestedAt, expiresAt: new Date(now() + manifest.approvals.ttlSeconds * 1000).toISOString(),
        approvers: [...verdict.approvers], rule: verdict.rule, reason: verdict.reason, renderId: cap.renderId,
      };
      const approval: Approval = { ...req0, id: randomUUID(), requestHash: requestHash(req0), status: 'pending' };
      await d.store.createApproval(approval);
      notifyChange('approval', principal.tenantId);
      await record({ widget: cap.widget, ...bound, outcome: 'pending_approval', rule: verdict.rule, reason: verdict.reason, context: { ...ctxExtra, approvalId: approval.id } });
      return { outcome: 'pending_approval', rule: verdict.rule, reason: verdict.reason, approvalId: approval.id, status: 202, timing: { totalMs: performance.now() - t0, backendMs: timing.backendMs } };
    }

    const te = performance.now();
    // The record's id always wins over an input of the same name: an action only ever touches its own record.
    const res = await d.backend.execute(a.execute.op, { ...cap.scope, ...v.input, id: cap.recordId }, backendCtx(principal, cap.jti, `cordon-${cap.jti}`));
    timing.backendMs += performance.now() - te;
    const out: ActResult = res.ok
      ? { outcome: 'executed', rule: verdict.rule, reason: verdict.reason, result: res.body, status: 200 }
      : { outcome: 'failed', rule: 'backend:rejected', reason: errorText(res.body), status: res.status >= 400 && res.status < 500 ? 422 : 502 };
    await record({ widget: cap.widget, ...bound, outcome: out.outcome as 'executed' | 'failed', rule: out.rule, reason: out.reason, context: { ...ctxExtra, backendStatus: res.status } });
    return { ...out, timing: { totalMs: performance.now() - t0, backendMs: timing.backendMs } };
  }

  // ---------------- Approvals ----------------

  async function listApprovals(token: string) {
    const principal = await principalOf(token);
    if (principal === undefined) return { ok: false as const, status: 401 as const, reason: 'Sign in again.' };
    const list = await d.store.listApprovals(principal.tenantId);
    return { ok: true as const, approvals: list.map((a) => ({ ...a, canDecide: canDecide(a, { ...principal }, now()).ok })) };
  }

  async function decide(token: string, approvalId: string, verdict: 'approve' | 'reject', surface: string): Promise<ActResult> {
    const principal = await principalOf(token);
    if (principal === undefined) return blocked('auth:invalid', 'Sign in again.', 401);
    const actor = actorOf(principal);
    const ctx = await contextOf(principal, true);
    const a = await d.store.getApproval(principal.tenantId, approvalId);
    const kind = `approval.${verdict}`;
    if (a === undefined) return blocked('approval:not-found', 'No such approval request.', 404);
    const base = { tenantId: principal.tenantId, actor, kind, surface: surfaceFor(principal, surface), widget: a.widget, action: a.action, recordId: a.recordId, renderId: a.renderId };
    const refuse = async (rule: string, reason: string, status = 403): Promise<ActResult> => {
      await audit({ ...base, outcome: 'refused', rule, reason, context: contextJson(ctx, { approvalId: a.id }) });
      return blocked(rule, reason, status);
    };
    if (principal.agent !== undefined) return refuse('approval:agent', 'Approvals are decided by a person, not through an AI assistant.');
    const check = canDecide(a, { ...principal }, now());
    if (!check.ok) return refuse(check.rule, check.reason, check.rule === 'approval:not-pending' ? 409 : 403);

    if (verdict === 'reject') {
      if (!(await d.store.updateApproval(a.tenantId, a.id, 'pending', { ...a, status: 'rejected', decidedBy: actor, decidedAt: iso() }))) return refuse('approval:not-pending', 'Someone else decided first.', 409);
      await audit({ ...base, outcome: 'rejected', rule: 'approval:rejected', context: contextJson(ctx, { approvalId: a.id }) });
      notifyChange('approval', a.tenantId);
      return { outcome: 'blocked', rule: 'approval:rejected', reason: 'Rejected.', status: 200 };
    }

    // Re-check the live stack before running an approved request: flag, permission, record, blocking rules.
    const w = manifest.widgets[a.widget];
    const spec = w?.actions[a.action];
    if (w === undefined || spec === undefined || w.lookup === undefined) return refuse('manifest:unknown-action', 'This action no longer exists.');
    if ((await d.tenantRules?.get(a.tenantId))?.actions[`${a.widget}.${a.action}`]?.off === true) return refuse(tenantRef(a.tenantId, a.widget, a.action, 'off'), 'Your organisation has turned this action off.');
    const g = await meets({ ...(spec.requires.flag === undefined ? {} : { flag: spec.requires.flag }) }, ctx);
    if (!g.ok) return refuse(g.rule, g.reason);
    let rec: unknown;
    try {
      rec = await d.backend.read(w.lookup.op, { ...a.scope, id: a.recordId }, backendCtx({ tenantId: a.tenantId, userId: principal.userId }, a.id), { fields: recordFields(w) });
      if (w.lookup.record !== undefined) rec = readPath(rec, w.lookup.record);
    } catch {
      return refuse('backend:record-not-found', 'That record no longer exists.', 404);
    }
    // The record must still be the requester's to reach, asked live (their attributes are not kept with the
    // request, so a rule on an attribute refuses here: the requester asks again).
    const requester: Principal = { tenantId: a.tenantId, userId: a.requestedBy.userId, roles: [...a.requestedBy.roles], attributes: {}, ...(a.requestedBy.agent === undefined ? {} : { agent: a.requestedBy.agent }) };
    const scope1 = { ...(a.scope ?? {}) };
    const inScope = scopedParams(a.widget, w, requester, scope1);
    if (!inScope.ok || Object.keys(scope1).some((k) => scope1[k] !== a.scope?.[k])) return refuse(inScope.ok ? accessRef(a.widget, 'params') : inScope.rule, 'That record is not one the requester can reach.');
    const reach = await reaches(a.widget, w, requester, rec, a.recordId, true);
    if (!reach.ok) return refuse(reach.rule, 'That record is not one the requester can reach.');
    const scope = scopeOf(ctx, rec, a.input);
    const stillBlocked = spec.rules.find((r) => !isDelegate(r) && r.decision === 'block' && allHold(r.when, scope));
    if (stillBlocked !== undefined && !isDelegate(stillBlocked)) return refuse(ruleRef(a.widget, a.action, stillBlocked.id), stillBlocked.reason);

    const decidedAt = iso();
    const approved: Approval = { ...a, status: 'approved', decidedBy: actor, decidedAt, signature: await signApproval(d.keys, a.id, a.requestHash, principal.userId, decidedAt), signatureKid: d.keys.kid };
    if (!(await d.store.updateApproval(a.tenantId, a.id, 'pending', approved))) return refuse('approval:not-pending', 'Someone else decided first.', 409);
    if (!(await verifyApproval(d.keys, approved))) return refuse('approval:tampered', 'The request changed after it was made.');
    await audit({ ...base, outcome: 'approved', rule: a.rule, context: contextJson(ctx, { approvalId: a.id }) });

    const res = await d.backend.execute(spec.execute.op, { ...a.scope, ...a.input, id: a.recordId }, backendCtx({ tenantId: a.tenantId, userId: a.requestedBy.userId, ...(a.requestedBy.agent === undefined ? {} : { agent: a.requestedBy.agent }) }, a.id, `cordon-approval-${a.id}`));
    await d.store.updateApproval(a.tenantId, a.id, 'approved', { ...approved, status: res.ok ? 'executed' : 'failed', result: { status: res.status, ok: res.ok } });
    notifyChange('approval', a.tenantId);
    const outcome = res.ok ? 'executed' : 'failed';
    await audit({
      ...base, actor: a.requestedBy, kind: 'action', outcome, rule: res.ok ? a.rule : 'backend:rejected', ...(res.ok ? {} : { reason: errorText(res.body) }),
      context: { approvalId: a.id, approvedBy: principal.userId, input: a.input as Record<string, Json>, backendStatus: res.status, flags: { ...ctx.flags } },
    });
    return res.ok
      ? { outcome: 'executed', rule: a.rule, reason: 'Approved and executed.', result: res.body, status: 200 }
      : { outcome: 'failed', rule: 'backend:rejected', reason: errorText(res.body), status: 422 };
  }

  return {
    render,
    readContext,
    act,
    listApprovals,
    decide,
    audit: (tenantId) => d.store.listAudit(tenantId),
    verify: async (tenantId) => verifyChain(await d.store.listAudit(tenantId), tenantId),
    snapshot: (hash) => d.store.getSnapshot(hash),
    updateManifest,
    notifyChange: (reason, tenantId) => notifyChange(reason, tenantId),
    async changeVersion(token) {
      const p = await principalOf(token);
      if (p === undefined) return { ok: false, status: 401 };
      return { ok: true, tenantId: p.tenantId, version: globalVersion + (tenantVersion.get(p.tenantId) ?? 0) };
    },
    onChange(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    manifestHash: () => manifestHash,
    currentManifest: () => manifest,
    jwks: () => d.keys.jwks,
    adoptManifest: (hash) => queueLoad(hash),
  };

  async function updateManifest(next: Manifest, u: ManifestUpdate): Promise<{ hash: string; changes: ManifestChange[] }> {
    const changes = diffManifests(manifest, next);
    const hash = sha256({ manifest: u.text });
    await d.store.putSnapshot(hash, { manifest: u.text });
    const previous = manifestHash;
    manifest = next;
    manifestHash = hash;
    notifyChange('manifest', undefined, hash);
    for (const tenantId of u.tenants) {
      await audit({
        tenantId,
        actor: { userId: u.actor.userId, roles: [...u.actor.roles] },
        kind: 'manifest.update',
        widget: '*',
        outcome: 'updated',
        rule: `manifest:version#${hash.slice(0, 12)}`,
        reason: `${String(changes.length)} setting${changes.length === 1 ? '' : 's'} changed.`,
        context: { changes: changes.slice(0, 50) as unknown as Json, ...(previous === undefined ? {} : { previous }) },
        snapshot: hash,
        surface: u.surface,
      });
    }
    return { hash, changes };
  }
}

function errorText(body: unknown): string {
  if (typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string') return (body as { error: string }).error.slice(0, 300);
  return 'The service rejected the request.';
}
