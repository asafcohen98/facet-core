// Write policy (principle 3: deny by default). `config/policies/<upstream>.yaml` names, per
// operation, whether it is allowed, needs approval or is blocked, and which roles may request and
// approve it. Anything the file does not list falls back to the spec: destructive verbs need
// approval, every other write is blocked. The file is validated against the spec at boot.
import { parse } from 'yaml';
import type { CatalogAction, UpstreamCatalog } from './catalog';
import { ROLE_PATTERN, type Session } from './sessions';

export type Decision = 'allow' | 'approval' | 'block';
const DECISIONS: readonly Decision[] = ['allow', 'approval', 'block'];

export interface ActionRule {
  readonly decision: Decision;
  /** Roles that may run or request it. Empty: any role in the session. */
  readonly requesters: readonly string[];
  /** Roles that may approve it (approval only). */
  readonly approvers: readonly string[];
  readonly reason?: string;
}

export interface UpstreamPolicy {
  readonly upstream: string;
  readonly defaultApprovers: readonly string[];
  readonly approvalTtlSeconds: number;
  readonly auditReaders: readonly string[];
  readonly actions: Readonly<Record<string, ActionRule>>;
}

export class PolicyError extends Error {}

const roles = (v: unknown, where: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((r) => typeof r === 'string' && ROLE_PATTERN.test(r))) {
    throw new PolicyError(`${where}: must be a list of roles (lowercase letters, digits, "-")`);
  }
  return v as string[];
};

const KNOWN_TOP = new Set(['version', 'upstream', 'defaults', 'actions']);
const KNOWN_DEFAULTS = new Set(['approvers', 'approval_ttl_seconds', 'audit_readers']);
const KNOWN_ACTION = new Set(['decision', 'requesters', 'approvers', 'reason']);

function unknownKeys(obj: Record<string, unknown>, known: ReadonlySet<string>, where: string): void {
  for (const k of Object.keys(obj)) if (!known.has(k)) throw new PolicyError(`${where}: unknown key "${k}"`);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Parses and validates a policy file against the upstream's catalog. Throws PolicyError. */
export function loadPolicy(yamlText: string, catalog: UpstreamCatalog): UpstreamPolicy {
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
  const actionsDoc = doc.actions ?? {};
  if (!isRecord(actionsDoc)) throw new PolicyError('actions must be a mapping');
  const actions: Record<string, ActionRule> = {};
  for (const [opId, raw] of Object.entries(actionsDoc)) {
    const where = `actions.${opId}`;
    if (catalog.action(opId) === undefined) throw new PolicyError(`${where}: no write operation with this id in the spec`);
    if (!isRecord(raw)) throw new PolicyError(`${where}: must be a mapping`);
    unknownKeys(raw, KNOWN_ACTION, where);
    if (!DECISIONS.includes(raw.decision as Decision)) throw new PolicyError(`${where}.decision: allow, approval or block`);
    if (raw.reason !== undefined && (typeof raw.reason !== 'string' || raw.reason.length > 500)) throw new PolicyError(`${where}.reason: text up to 500 characters`);
    const approvers = roles(raw.approvers, `${where}.approvers`);
    if (raw.decision === 'approval' && approvers.length === 0 && defaultApprovers.length === 0) {
      throw new PolicyError(`${where}: approval needs approvers (here or in defaults)`);
    }
    actions[opId] = {
      decision: raw.decision as Decision,
      requesters: roles(raw.requesters, `${where}.requesters`),
      approvers: approvers.length > 0 ? approvers : defaultApprovers,
      ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
    };
  }
  return { upstream: catalog.upstream, defaultApprovers, approvalTtlSeconds: ttl, auditReaders: roles(defaults.audit_readers, 'defaults.audit_readers'), actions };
}

export interface ActionDecision {
  readonly decision: Decision;
  /** Which rule decided: logged with every decision. */
  readonly rule: string;
  readonly reason: string;
  readonly approvers: readonly string[];
}

/** The decision for one session invoking one action. Pure. */
export function decideAction(policy: UpstreamPolicy, entry: CatalogAction, session: Session): ActionDecision {
  const id = entry.action.operationId;
  if (!session.elements.includes(entry.element)) {
    return { decision: 'block', rule: 'session:element-not-granted', reason: 'This element is not part of your session.', approvers: [] };
  }
  const rule = policy.actions[id];
  if (rule === undefined) {
    return entry.action.destructive
      ? { decision: 'approval', rule: `default:destructive-verb:${entry.action.verb}`, reason: entry.action.policyReason, approvers: policy.defaultApprovers }
      : { decision: 'block', rule: 'default:deny-unlisted-write', reason: entry.action.policyReason, approvers: [] };
  }
  if (rule.decision !== 'block' && rule.requesters.length > 0 && !rule.requesters.includes(session.role)) {
    return { decision: 'block', rule: `policy:${policy.upstream}#${id}:requesters`, reason: `Only ${rule.requesters.join(' or ')} may run this action.`, approvers: [] };
  }
  return {
    decision: rule.decision,
    rule: `policy:${policy.upstream}#${id}`,
    reason: rule.reason ?? (rule.decision === 'block' ? 'Blocked by policy.' : rule.decision === 'approval' ? 'Needs approval before it runs.' : 'Allowed by policy.'),
    approvers: rule.decision === 'approval' ? rule.approvers : [],
  };
}
