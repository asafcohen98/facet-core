// Drafts a manifest from the spec alone: deterministic code, no model. Everything inferred is marked
// `needs-review`; a draft never renders until a person approves it (the gateway serves approved
// manifests only). `checkManifest` keeps an approved manifest honest when the spec moves on.
import type { Action, Field, Resource } from '@facet/spec-parser';
import { parseManifest, type ActionEntry, type Classification, type FieldEntry, type Manifest, type ManifestInput } from './manifest';

// ---------- field classification ----------

const SECRET_NAME = /(^|[._])(password|passwd|passphrase|secret|client_secret|token|access_token|refresh_token|api_?key|private_?key|credential|credentials|otp|pin|seed)s?$/i;
const PII_NAME = /(^|[._])(e?mail|email_address|phone|phone_number|mobile|first_?name|last_?name|full_?name|display_?name|given_?name|surname|birth_?date|date_of_birth|dob|address|street|postcode|postal_code|zip|ssn|national_id|passport|owner|username|user_name|login|assignee|reporter)$/i;
const PII_TEXT = /\b(e-?mail address|full name|phone number|home address|date of birth|personal data)\b/i;
const SENSITIVE_NAME = /(^|[._])(ip|ip_address|ipv4|ipv6|mac|mac_address|ports?|cve|cvss|cvss_?score|exploit\w*|vuln\w*|installed_version|fix_version|agent_version|kernel\w*|risk|risk_score|technique|mitre\w*)$/i;
const SENSITIVE_TEXT = /\b(vulnerab\w*|exploit\w*|CVE|ATT&CK|attacker|attack)\b/;

export interface Inferred {
  readonly classification: Classification;
  readonly basis: string;
}

/** Most restrictive first: secret, then PII, then security-sensitive; anything else is internal. */
export function classifyField(field: Pick<Field, 'path' | 'format' | 'description' | 'sensitive'>): Inferred {
  const name = field.path;
  if (field.sensitive) return { classification: 'secret', basis: 'Inferred: the spec marks it writeOnly or format password.' };
  if (SECRET_NAME.test(name)) return { classification: 'secret', basis: `Inferred from the field name "${name}".` };
  // Network addresses are not postal addresses.
  if (/(^|[._])(ip|mac)_?address$/i.test(name)) return { classification: 'security-sensitive', basis: `Inferred from the field name "${name}".` };
  if (field.format === 'email') return { classification: 'pii', basis: 'Inferred: format email.' };
  if (PII_NAME.test(name)) return { classification: 'pii', basis: `Inferred from the field name "${name}".` };
  if (field.description !== undefined && PII_TEXT.test(field.description)) return { classification: 'pii', basis: 'Inferred from the field description.' };
  if (field.format === 'ipv4' || field.format === 'ipv6') return { classification: 'security-sensitive', basis: `Inferred: format ${field.format}.` };
  if (SENSITIVE_NAME.test(name)) return { classification: 'security-sensitive', basis: `Inferred from the field name "${name}".` };
  if (field.description !== undefined && SENSITIVE_TEXT.test(field.description)) return { classification: 'security-sensitive', basis: 'Inferred from the field description.' };
  return { classification: 'internal', basis: 'No rule matched; internal until someone reviews it.' };
}

// ---------- business context from the spec's own words ----------

/** Shortens spec text to a manifest limit at a word boundary. */
const clip = (t: string, max: number): string => (t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`);

const sentences = (t: string | undefined, max = 300): string[] =>
  (t ?? '').split(/(?<=[.!?])\s+(?=[A-Z])/).map((s) => clip(s.trim(), max)).filter((s) => s.length > 0);

const UNDO_PAIRS: readonly (readonly [string, string])[] = [
  ['isolate', 'release'], ['quarantine', 'release'], ['quarantine', 'restore'], ['disable', 'enable'], ['lock', 'unlock'],
  ['suspend', 'resume'], ['block', 'unblock'], ['deactivate', 'activate'], ['archive', 'unarchive'], ['contain', 'release'],
];
const NOT_REVERSIBLE = /\b(cannot be undone|can ?not be reopened|cannot be reopened|irreversible|permanently)\b/i;

function draftAction(a: Action, resource: Resource): ActionEntry {
  const s = sentences(a.description ?? a.summary);
  const verb = a.verb.split('-')[0] ?? a.verb;
  const undo = resource.actions.find((o) => o !== a && UNDO_PAIRS.some(([x, y]) => x === verb && (o.verb === y || o.verb.startsWith(`${y}-`))));
  const notReversible = NOT_REVERSIBLE.test(a.description ?? '') || a.method === 'delete';
  const purpose = s[0] ?? a.label;
  const preconditions = s.filter((x) => /^(Use|Only|Requires|Must)\b/.test(x));
  const sideEffects = s.slice(1).filter((x) => !preconditions.includes(x) && !/^(Reversible|Reverses)\b/.test(x) && !NOT_REVERSIBLE.test(x));
  return {
    operationId: a.operationId,
    label: clip(a.label, 120),
    purpose: clip(purpose, 500),
    preconditions: preconditions.slice(0, 10),
    sideEffects: sideEffects.slice(0, 10),
    reversibility: notReversible
      ? { reversible: 'no', note: s.find((x) => NOT_REVERSIBLE.test(x)) ?? 'Deletes data.' }
      : undo !== undefined
        ? { reversible: 'yes', undoWith: undo.operationId, note: `Undo with ${undo.label}.` }
        : { reversible: 'unknown' },
    blastRadius: `One ${resource.singular.toLowerCase()} per call.`,
    // Deny by default (principle 3): destructive verbs need approval, every other write is blocked.
    policy: a.destructive ? { decision: 'approval', reason: a.policyReason } : { decision: 'block', reason: a.policyReason },
    review: 'needs-review',
  };
}

export interface DraftOptions {
  readonly upstream: string;
  readonly owner: string;
  /** ISO date for the changelog. */
  readonly date: string;
}

/** A draft manifest for one resource. Valid against the schema; never approved. */
export function draftManifest(resource: Resource, o: DraftOptions): Manifest {
  const listText = sentences(resource.list?.description);
  const fields: FieldEntry[] = resource.fields.map((f) => ({ path: f.path, label: clip(f.label, 120), ...classifyField(f), review: 'needs-review' }));
  const draft: ManifestInput = {
    manifestVersion: 1,
    element: `${o.upstream}.${resource.id}`,
    upstream: o.upstream,
    resource: resource.id,
    title: clip(resource.label, 120),
    purpose: clip(resource.description ?? `${resource.label} from ${o.upstream}.`, 500),
    whenToUse: listText.length > 0 ? listText.slice(0, 3) : [`To look at ${resource.label.toLowerCase()}.`],
    businessContext: clip([resource.description, resource.list?.description].filter((x) => x !== undefined && x !== '').join(' ') || `${resource.label} from ${o.upstream}.`, 2000),
    fields,
    actions: resource.actions.map((a) => draftAction(a, resource)),
    render: {},
    lifecycle: { version: '0.1.0', status: 'draft', owner: o.owner, changelog: [{ version: '0.1.0', date: o.date, note: 'Drafted from the OpenAPI spec. Needs review.' }] },
  };
  return parseManifest(draft, `draft for ${resource.id}`);
}

// ---------- drift between an approved manifest and the spec ----------

export interface Drift {
  /** Fields in the spec with no classification: hidden until someone classifies them. */
  readonly unclassifiedFields: readonly string[];
  /** Fields the manifest classifies that the spec no longer has. */
  readonly staleFields: readonly string[];
  /** Write operations with no entry: they fall back to deny-by-default. */
  readonly unlistedActions: readonly string[];
  readonly staleActions: readonly string[];
  /** Action labels that no longer match the spec (the spec wins, principle 4). */
  readonly relabelled: readonly string[];
}

export function checkManifest(m: Manifest, resource: Resource): Drift {
  const specFields = new Set(resource.fields.map((f) => f.path));
  const mFields = new Set(m.fields.map((f) => f.path));
  const specOps = new Map(resource.actions.map((a) => [a.operationId, a]));
  const mOps = new Set(m.actions.map((a) => a.operationId));
  return {
    unclassifiedFields: [...specFields].filter((p) => !mFields.has(p)),
    staleFields: [...mFields].filter((p) => !specFields.has(p)),
    unlistedActions: [...specOps.keys()].filter((op) => !mOps.has(op)),
    staleActions: [...mOps].filter((op) => !specOps.has(op)),
    relabelled: m.actions.filter((a) => specOps.has(a.operationId) && specOps.get(a.operationId)?.label !== a.label).map((a) => a.operationId),
  };
}

export const driftFree = (d: Drift): boolean => Object.values(d).every((v: readonly string[]) => v.length === 0);

// ---------- what people and agents are shown ----------

/**
 * The approved business context, as the Explain panel shows it and MCP tool descriptions (M6) use it.
 * Policies are left out: who is masked or blocked is the vendor's packaging, not the user's business.
 */
export interface Explanation {
  readonly element: string;
  readonly title: string;
  readonly purpose: string;
  readonly whenToUse: readonly string[];
  readonly businessContext: string;
  readonly actions: readonly Pick<ActionEntry, 'operationId' | 'label' | 'purpose' | 'preconditions' | 'sideEffects' | 'reversibility' | 'blastRadius'>[];
  readonly fields: readonly Pick<FieldEntry, 'path' | 'label' | 'classification'>[];
  readonly version: string;
  readonly status: Manifest['lifecycle']['status'];
  readonly owner: string;
  readonly approvedBy?: string;
  readonly approvedAt?: string;
  readonly deprecatedOn?: string;
}

export function explain(m: Manifest): Explanation {
  const l = m.lifecycle;
  return {
    element: m.element, title: m.title, purpose: m.purpose, whenToUse: m.whenToUse, businessContext: m.businessContext,
    actions: m.actions.map(({ operationId, label, purpose, preconditions, sideEffects, reversibility, blastRadius }) => ({ operationId, label, purpose, preconditions, sideEffects, reversibility, blastRadius })),
    fields: m.fields.map(({ path, label, classification }) => ({ path, label, classification })),
    version: l.version, status: l.status, owner: l.owner,
    ...(l.approvedBy === undefined ? {} : { approvedBy: l.approvedBy }),
    ...(l.approvedAt === undefined ? {} : { approvedAt: l.approvedAt }),
    ...(l.deprecatedOn === undefined ? {} : { deprecatedOn: l.deprecatedOn }),
  };
}
