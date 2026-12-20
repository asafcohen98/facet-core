// The element manifest: the single source of truth that the gateway, runtime, Studio and MCP server all
// read for one element. It says what the element is for (business context, shown to people in the Explain
// panel and to AI assistants in tool descriptions), how each field is classified, and which policies
// apply on every render and every action. Drafted from the spec; approved by the vendor's PM.
import { z } from 'zod';

const ID = /^[a-z][a-z0-9-]{0,39}$/;
const ELEMENT = /^[a-z][a-z0-9-]*(\.[a-zA-Z0-9_-]+)+$/;
const OPERATION = /^[A-Za-z][A-Za-z0-9_.-]{0,119}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A dot path into a record. Any printable property name, never a prototype key. */
const fieldPath = z.string().min(1).max(200).refine(
  (p) => p.split('.').every((seg) => /^[\x21-\x7e]{1,100}$/.test(seg) && !['__proto__', 'constructor', 'prototype'].includes(seg)),
  { error: 'a dot path of printable property names, without prototype keys' },
);
const text = (max: number) => z.string().trim().min(1).max(max);
const id = z.string().regex(ID, { error: 'lowercase letters, digits and "-", starting with a letter' });
const distinct = (xs: readonly string[]): boolean => new Set(xs).size === xs.length;

export const CLASSIFICATIONS = ['public', 'internal', 'pii', 'secret', 'security-sensitive'] as const;
export const Classification = z.enum(CLASSIFICATIONS);
export type Classification = z.infer<typeof Classification>;

export const SURFACES = ['web', 'iframe', 'mcp'] as const;
export const Surface = z.enum(SURFACES);
export type Surface = z.infer<typeof Surface>;

/** Whether a person has checked a drafted value. Approved manifests contain no `needs-review`. */
export const Review = z.enum(['needs-review', 'approved']);

/**
 * Who a rule is about. Every list that is present must contain the session's value; `{}` means everyone.
 * Tiers and accounts come from the tenant record in the gateway, roles from the vendor-issued session.
 */
export const Audience = z.strictObject({
  tiers: z.array(id).min(1).optional(),
  roles: z.array(id).min(1).optional(),
  accounts: z.array(z.uuid()).min(1).optional(),
});
export type Audience = z.infer<typeof Audience>;

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const timeZone = z.string().max(64).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, { error: 'not an IANA time zone' });

/** Local wall-clock window, start inclusive, end exclusive. `start > end` spans midnight. */
export const TimeWindow = z.strictObject({
  days: z.array(z.enum(DAYS)).min(1).max(7).refine((d) => distinct(d), { error: 'days repeat' }),
  start: z.string().regex(HHMM),
  end: z.string().regex(HHMM),
  timeZone,
}).refine((w) => w.start !== w.end, { error: 'start and end must differ' });
export type TimeWindow = z.infer<typeof TimeWindow>;

const scalar = z.union([z.string().max(200), z.number(), z.boolean()]);
/** A row condition on one field of the record. */
export const Condition = z.strictObject({
  field: fieldPath,
  op: z.enum(['eq', 'ne', 'in', 'not-in', 'contains', 'not-contains']),
  value: z.union([scalar, z.array(scalar).min(1).max(100)]),
});
export type Condition = z.infer<typeof Condition>;

// ---------- render policies ----------

/** Rules evaluated on every render. Every rule has an id that the audit log names. */
export const RenderPolicy = z.strictObject({
  /** Who may see the element at all. Absent: everyone the session grants it to. */
  audience: z.strictObject({ id, allow: z.array(Audience).min(1), reason: text(300) }).optional(),
  /** Where the element may render. Absent: every surface. */
  surfaces: z.strictObject({ id, allow: z.array(Surface).min(1), reason: text(300) }).optional(),
  /** When it may render, for whom. */
  timeWindows: z.array(z.strictObject({ id, when: Audience, window: TimeWindow, reason: text(300) })).max(20).default([]),
  /** Tenants whose data-residency tag is not listed cannot render it. */
  residency: z.strictObject({ id, regions: z.array(id).min(1), reason: text(300) }).optional(),
  /** Field treatment by classification. `secret` fields are always hidden and need no rule. */
  masks: z.array(z.strictObject({
    id, when: Audience, classifications: z.array(Classification).min(1), treatment: z.enum(['mask', 'hide']), reason: text(300),
  })).max(50).default([]),
  /** Only rows matching every `keep` condition are returned to sessions the rule is about. */
  rowScopes: z.array(z.strictObject({ id, when: Audience, keep: z.array(Condition).min(1).max(10), reason: text(300) })).max(20).default([]),
  /** Volume and rate limits per session for this element. */
  volume: z.array(z.strictObject({
    id, when: Audience, maxRows: z.int().min(1).max(100_000).optional(), readsPerMinute: z.int().min(1).max(10_000).optional(), reason: text(300),
  }).refine((v) => v.maxRows !== undefined || v.readsPerMinute !== undefined, { error: 'set maxRows or readsPerMinute' })).max(20).default([]),
  /** Export (CSV through the gateway) and copy are denied unless a rule allows them. */
  export: z.array(z.strictObject({ id, when: Audience })).max(20).default([]),
  copy: z.array(z.strictObject({ id, when: Audience })).max(20).default([]),
});
export type RenderPolicy = z.infer<typeof RenderPolicy>;

// ---------- fields and actions ----------

export const FieldEntry = z.strictObject({
  path: fieldPath,
  label: text(120),
  classification: Classification,
  review: Review,
  /** Why it has this classification: the inference rule for drafts, the reviewer's note when approved. */
  basis: text(300),
});
export type FieldEntry = z.infer<typeof FieldEntry>;

export const ActionPolicy = z.strictObject({
  decision: z.enum(['allow', 'approval', 'block']),
  /** Roles that may run or request it. Absent: any role the session has. */
  requesters: z.array(id).min(1).optional(),
  /** Roles that may approve it. Absent: the upstream's default approvers. */
  approvers: z.array(id).min(1).optional(),
  /** Tiers / roles / accounts that get the action at all (a pricing lever). Absent: everyone. */
  audience: z.strictObject({ allow: z.array(Audience).min(1), reason: text(300) }).optional(),
  timeWindow: z.strictObject({ window: TimeWindow, reason: text(300) }).optional(),
  reason: text(500).optional(),
});
export type ActionPolicy = z.infer<typeof ActionPolicy>;

export const ActionEntry = z.strictObject({
  operationId: z.string().regex(OPERATION),
  /** From the spec; shown, never used to pick the call (principle 4). */
  label: text(120),
  purpose: text(500),
  preconditions: z.array(text(300)).max(10),
  sideEffects: z.array(text(300)).max(10),
  reversibility: z.strictObject({
    reversible: z.enum(['yes', 'no', 'unknown']),
    /** The action in this manifest that undoes it. */
    undoWith: z.string().regex(OPERATION).optional(),
    note: text(300).optional(),
  }),
  blastRadius: text(300),
  policy: ActionPolicy,
  review: Review,
});
export type ActionEntry = z.infer<typeof ActionEntry>;

export const Lifecycle = z.strictObject({
  version: z.string().regex(SEMVER),
  status: z.enum(['draft', 'approved', 'deprecated']),
  owner: text(120),
  approvedBy: text(120).optional(),
  approvedAt: z.iso.datetime().optional(),
  deprecatedOn: z.iso.date().optional(),
  changelog: z.array(z.strictObject({
    version: z.string().regex(SEMVER),
    date: z.iso.date(),
    note: text(500),
    /**
     * Field renames that arrived with this version (written by sync, M4b). The gateway uses them to
     * serve an embed pinned to an older version in the shape it was built for.
     */
    renames: z.array(z.strictObject({ from: z.string().min(1).max(200), to: z.string().min(1).max(200) })).max(100).optional(),
  })).min(1).max(200),
});

export const Manifest = z.strictObject({
  manifestVersion: z.literal(1),
  element: z.string().regex(ELEMENT),
  upstream: id,
  resource: z.string().min(1).max(200),
  title: text(120),
  purpose: text(500),
  whenToUse: z.array(text(300)).max(10),
  businessContext: text(2000),
  fields: z.array(FieldEntry).max(500).refine((fs) => distinct(fs.map((f) => f.path)), { error: 'field paths repeat' }),
  actions: z.array(ActionEntry).max(100).refine((as) => distinct(as.map((a) => a.operationId)), { error: 'actions repeat' }),
  render: RenderPolicy,
  lifecycle: Lifecycle,
}).superRefine((m, ctx) => {
  const ruleIds = [
    m.render.audience?.id, m.render.surfaces?.id, m.render.residency?.id,
    ...m.render.timeWindows.map((r) => r.id), ...m.render.masks.map((r) => r.id), ...m.render.rowScopes.map((r) => r.id),
    ...m.render.volume.map((r) => r.id), ...m.render.export.map((r) => r.id), ...m.render.copy.map((r) => r.id),
  ].filter((x): x is string => x !== undefined);
  const seen = new Set<string>();
  for (const r of ruleIds) {
    if (seen.has(r)) ctx.addIssue({ code: 'custom', path: ['render'], message: `rule id "${r}" is used twice` });
    seen.add(r);
  }
  const ops = new Set(m.actions.map((a) => a.operationId));
  m.actions.forEach((a, i) => {
    if (a.reversibility.undoWith !== undefined && !ops.has(a.reversibility.undoWith)) {
      ctx.addIssue({ code: 'custom', path: ['actions', i, 'reversibility', 'undoWith'], message: `no action "${a.reversibility.undoWith}" in this manifest` });
    }
  });
  if (!m.element.startsWith(`${m.upstream}.`)) ctx.addIssue({ code: 'custom', path: ['element'], message: `must start with "${m.upstream}."` });
  if (m.lifecycle.status === 'approved') {
    if (m.lifecycle.approvedBy === undefined || m.lifecycle.approvedAt === undefined) {
      ctx.addIssue({ code: 'custom', path: ['lifecycle'], message: 'an approved manifest names who approved it and when' });
    }
    m.fields.forEach((f, i) => { if (f.review !== 'approved') ctx.addIssue({ code: 'custom', path: ['fields', i, 'review'], message: `field "${f.path}" still needs review` }); });
    m.actions.forEach((a, i) => {
      if (a.review !== 'approved') ctx.addIssue({ code: 'custom', path: ['actions', i, 'review'], message: `action "${a.operationId}" still needs review` });
      if (a.reversibility.reversible === 'unknown') ctx.addIssue({ code: 'custom', path: ['actions', i, 'reversibility'], message: `say whether "${a.operationId}" can be undone` });
    });
  }
  if (m.lifecycle.changelog.every((c) => c.version !== m.lifecycle.version)) {
    ctx.addIssue({ code: 'custom', path: ['lifecycle', 'changelog'], message: 'the changelog has no entry for the current version' });
  }
});
export type Manifest = z.infer<typeof Manifest>;
/** What a manifest file may contain before defaults are applied. */
export type ManifestInput = z.input<typeof Manifest>;

export class ManifestError extends Error {
  constructor(message: string, readonly issues: readonly string[]) {
    super(`${message}\n${issues.map((i) => `  - ${i}`).join('\n')}`);
  }
}

/** Parses a manifest; throws ManifestError listing every problem with its path. */
export function parseManifest(input: unknown, source = 'manifest'): Manifest {
  const r = Manifest.safeParse(input);
  if (r.success) return r.data;
  throw new ManifestError(`${source} is not a valid element manifest`, r.error.issues.map((i) => `${i.path.length === 0 ? '(root)' : i.path.join('.')}: ${i.message}`));
}

/** Rule ids in the audit log: `manifest:<element>@<version>#<rule>`. */
export const ruleRef = (m: Pick<Manifest, 'element' | 'lifecycle'>, rule: string): string => `manifest:${m.element}@${m.lifecycle.version}#${rule}`;
