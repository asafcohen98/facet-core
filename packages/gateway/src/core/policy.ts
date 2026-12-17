// Write policy (principle 3: deny by default). From M3b each action's rule lives in its element's
// approved manifest (config/manifests/<upstream>/<resource>.json); `config/policies/<upstream>.yaml`
// keeps only upstream-wide defaults (approvers, approval lifetime, audit readers). An action no
// manifest lists falls back to the spec: destructive verbs need approval, every other write is blocked.
// An action is never available to someone who may not see its element (render policy first).
import { parse } from 'yaml';
import { checkManifest, ruleRef, type Audience, type Manifest, type TimeWindow } from '@facet/runtime';
import type { CatalogAction, UpstreamCatalog } from './catalog';
import { decideRender, describeWindow, inWindow, matchesAudience, type Viewer } from './render';
import { ROLE_PATTERN, type Session } from './sessions';

export type Decision = 'allow' | 'approval' | 'block';

export interface ActionRule {
  readonly decision: Decision;
  /** Roles that may run or request it. Empty: any role in the session. */
  readonly requesters: readonly string[];
  /** Roles that may approve it (approval only). */
  readonly approvers: readonly string[];
  readonly reason?: string;
  readonly audience?: { readonly allow: readonly Audience[]; readonly reason: string };
  readonly timeWindow?: { readonly window: TimeWindow; readonly reason: string };
  /** Rule id for the audit log, e.g. `manifest:halvard.hosts@1.0.0#action:isolateHost`. */
  readonly rule: string;
}

export interface UpstreamPolicy {
  readonly upstream: string;
  readonly defaultApprovers: readonly string[];
  readonly approvalTtlSeconds: number;
  readonly auditReaders: readonly string[];
  readonly actions: Readonly<Record<string, ActionRule>>;
  /** Approved manifests by element name. An element without one never renders. */
  readonly manifests: Readonly<Record<string, Manifest>>;
  /** Spec fields no manifest classifies yet: hidden until someone classifies them. */
  readonly warnings: readonly string[];
}

export class PolicyError extends Error {}

const roles = (v: unknown, where: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((r) => typeof r === 'string' && ROLE_PATTERN.test(r))) {
    throw new PolicyError(`${where}: must be a list of roles (lowercase letters, digits, "-")`);
  }
  return v as string[];
};

const KNOWN_TOP = new Set(['version', 'upstream', 'defaults']);
const KNOWN_DEFAULTS = new Set(['approvers', 'approval_ttl_seconds', 'audit_readers']);

function unknownKeys(obj: Record<string, unknown>, known: ReadonlySet<string>, where: string): void {
  for (const k of Object.keys(obj)) {
    if (where === 'policy' && k === 'actions') throw new PolicyError('policy: actions now live in element manifests (config/manifests/<upstream>/)');
    if (!known.has(k)) throw new PolicyError(`${where}: unknown key "${k}"`);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Parses the upstream defaults and binds the approved manifests to the upstream's catalog. Throws
 * PolicyError on anything that does not line up with the spec: unknown elements or operations,
 * unapproved manifests, labels that changed, or approval without approvers.
 */
export function loadPolicy(yamlText: string, catalog: UpstreamCatalog, manifests: readonly Manifest[] = []): UpstreamPolicy {
  let doc: unknown;
  try {
    doc = parse(yamlText, { maxAliasCount: 0, prettyErrors: true });
  } catch (e) {
    throw new PolicyError(`not valid YAML: ${e instanceof Error ? e.message.split('\n')[0] ?? '' : ''}`);
  }
  if (!isRecord(doc)) throw new PolicyError('policy must be a mapping');
  unknownKeys(doc, KNOWN_TOP, 'policy');
  if (doc.version !== 1) throw new PolicyError('version must be 1');
  if (doc.upstream !== catalog.upstream) throw new PolicyError(`upstream must be "${catalog.upstream}"`);
  const defaults = doc.defaults === undefined ? {} : doc.defaults;
  if (!isRecord(defaults)) throw new PolicyError('defaults must be a mapping');
  unknownKeys(defaults, KNOWN_DEFAULTS, 'defaults');
  const defaultApprovers = roles(defaults.approvers, 'defaults.approvers');
  const ttl = defaults.approval_ttl_seconds ?? 86_400;
  if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 60 || ttl > 7 * 86_400) {
    throw new PolicyError('defaults.approval_ttl_seconds must be 60 to 604800');
  }

  const actions: Record<string, ActionRule> = {};
  const byElement: Record<string, Manifest> = {};
  const warnings: string[] = [];
  for (const m of manifests) {
    const where = `manifest ${m.element}`;
    if (m.upstream !== catalog.upstream) throw new PolicyError(`${where}: upstream must be "${catalog.upstream}"`);
    if (!catalog.elements.has(m.element)) throw new PolicyError(`${where}: no such element in the spec`);
    if (m.lifecycle.status === 'draft') throw new PolicyError(`${where}: drafts are never served; approve it first`);
    if (Object.hasOwn(byElement, m.element)) throw new PolicyError(`${where}: listed twice`);
    const resource = catalog.model.resources.find((r) => `${catalog.upstream}.${r.id}` === m.element);
    if (resource === undefined) throw new PolicyError(`${where}: no such resource`);
    const drift = checkManifest(m, resource);
    if (drift.staleActions.length > 0) throw new PolicyError(`${where}: actions no longer in the spec: ${drift.staleActions.join(', ')}`);
    if (drift.relabelled.length > 0) throw new PolicyError(`${where}: action labels changed in the spec: ${drift.relabelled.join(', ')} (re-approve the manifest)`);
    // A scope on a field the list does not return would empty every list (conditions fail closed).
    const listed = resource.listFields;
    if (resource.list !== undefined && listed !== undefined) {
      for (const scope of m.render.rowScopes) {
        for (const c of scope.keep) {
          if (!listed.some((f) => f.path === c.field || c.field.startsWith(`${f.path}.`))) {
            throw new PolicyError(`${where}: row scope "${scope.id}" filters on "${c.field}", which the list does not return`);
          }
        }
      }
    }
    for (const f of drift.unclassifiedFields) warnings.push(`${m.element}: field "${f}" is not classified and stays hidden`);
    for (const f of drift.staleFields) warnings.push(`${m.element}: field "${f}" is no longer in the spec`);
    byElement[m.element] = m;
    for (const a of m.actions) {
      const p = a.policy;
      const approvers = p.approvers ?? defaultApprovers;
      if (p.decision === 'approval' && approvers.length === 0) throw new PolicyError(`${where}: ${a.operationId} needs approvers (here or in defaults)`);
      actions[a.operationId] = {
        decision: p.decision,
        requesters: p.requesters ?? [],
        approvers,
        rule: ruleRef(m, `action:${a.operationId}`),
        ...(p.reason === undefined ? {} : { reason: p.reason }),
        ...(p.audience === undefined ? {} : { audience: p.audience }),
        ...(p.timeWindow === undefined ? {} : { timeWindow: p.timeWindow }),
      };
    }
  }
  return {
    upstream: catalog.upstream, defaultApprovers, approvalTtlSeconds: ttl, auditReaders: roles(defaults.audit_readers, 'defaults.audit_readers'),
    actions, manifests: byElement, warnings,
  };
}

export interface ActionDecision {
  readonly decision: Decision;
  /** Which rule decided: logged with every decision. */
  readonly rule: string;
  readonly reason: string;
  readonly approvers: readonly string[];
}

const block = (rule: string, reason: string): ActionDecision => ({ decision: 'block', rule, reason, approvers: [] });

/** The decision for one viewer invoking one action at `now`. Pure. */
export function decideAction(policy: UpstreamPolicy, entry: CatalogAction, session: Session, viewer: Viewer, now: number): ActionDecision {
  const id = entry.action.operationId;
  if (!session.elements.includes(entry.element)) return block('session:element-not-granted', 'This element is not part of your session.');
  const render = decideRender(entry.element, policy.manifests[entry.element], viewer, now);
  if (render.decision === 'deny') return block(render.rule, render.reason);

  const rule = Object.hasOwn(policy.actions, id) ? policy.actions[id] : undefined;
  if (rule === undefined) {
    return entry.action.destructive
      ? { decision: 'approval', rule: `default:destructive-verb:${entry.action.verb}`, reason: entry.action.policyReason, approvers: policy.defaultApprovers }
      : block('default:deny-unlisted-write', entry.action.policyReason);
  }
  if (rule.decision !== 'block') {
    if (rule.audience !== undefined && !rule.audience.allow.some((a) => matchesAudience(a, viewer))) return block(`${rule.rule}:audience`, rule.audience.reason);
    if (rule.requesters.length > 0 && !rule.requesters.includes(session.role)) {
      return block(`${rule.rule}:requesters`, `Only ${rule.requesters.join(' or ')} may run this action.`);
    }
    if (rule.timeWindow !== undefined && !inWindow(rule.timeWindow.window, now)) {
      return block(`${rule.rule}:time-window`, `${rule.timeWindow.reason} Allowed: ${describeWindow(rule.timeWindow.window)}.`);
    }
  }
  return {
    decision: rule.decision,
    rule: rule.rule,
    reason: rule.reason ?? (rule.decision === 'block' ? 'Blocked by policy.' : rule.decision === 'approval' ? 'Needs approval before it runs.' : 'Allowed by policy.'),
    approvers: rule.decision === 'approval' ? rule.approvers : [],
  };
}

/** Is the action outside its time window right now? Checked again when an approved request runs. */
export function outsideWindow(policy: UpstreamPolicy, operationId: string, now: number): ActionDecision | undefined {
  const rule = Object.hasOwn(policy.actions, operationId) ? policy.actions[operationId] : undefined;
  if (rule?.timeWindow === undefined || inWindow(rule.timeWindow.window, now)) return undefined;
  return block(`${rule.rule}:time-window`, `${rule.timeWindow.reason} Allowed: ${describeWindow(rule.timeWindow.window)}.`);
}
