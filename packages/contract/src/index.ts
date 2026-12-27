// The internal JSON UI contract. The engine emits a UiPayload after enforcement; renderers (the console,
// the MCP app) and protocol adapters (HTTP, MCP Apps) consume it and know nothing else. Everything in a
// payload has already passed the Render Gate: hidden fields are absent, masked values are replaced, and
// each action carries a capability token minted for this user, this record and this render.
import { z } from 'zod';

export const CONTRACT_VERSION = 1;
export const MASK = '••••••';

const Plain = z.union([z.string(), z.number(), z.boolean(), z.null()]);
/** A field's value: a plain value, or for a field inside a record's lists, one per item (at most a list of lists). */
export const Value = z.union([Plain, z.array(z.union([Plain, z.array(Plain).max(200)])).max(200)]);
export type Value = z.infer<typeof Value>;

export const UiField = z.strictObject({
  key: z.string().min(1).max(300),
  label: z.string().min(1).max(120),
  treatment: z.enum(['clear', 'masked']),
  format: z.enum(['text', 'currency', 'date', 'status']).default('text'),
  /** May this field's value reach the agent's model (not only the rendered UI)? Default no. */
  toModel: z.boolean().default(false),
});
export type UiField = z.infer<typeof UiField>;

export const UiInput = z.strictObject({
  name: z.string().min(1).max(60),
  label: z.string().min(1).max(120),
  type: z.enum(['number', 'string', 'choice', 'boolean']),
  required: z.boolean(),
  min: z.number().optional(),
  max: z.number().optional(),
  maxLength: z.number().int().optional(),
  /** For a `choice`: the only values the Action Gate accepts. */
  options: z.array(z.string().min(1).max(120)).max(50).optional(),
});
export type UiInput = z.infer<typeof UiInput>;

export const UiAction = z.strictObject({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(120),
  /** Opaque, short-lived, single-use. The only thing the Action Gate accepts besides the input. */
  capability: z.string().min(1).max(4096),
  expiresAt: z.string(),
  inputs: z.array(UiInput).max(20),
  /** Shown to the person before they confirm, e.g. "Over $500 needs a finance manager's approval." */
  notes: z.array(z.string().max(300)).max(5),
});
export type UiAction = z.infer<typeof UiAction>;

export const UiRow = z.strictObject({
  id: z.string().min(1).max(200),
  values: z.record(z.string(), Value),
  actions: z.array(UiAction).max(20),
});
export type UiRow = z.infer<typeof UiRow>;

export const UiView = z.strictObject({
  version: z.literal(CONTRACT_VERSION),
  renderId: z.string().min(1),
  widget: z.string().min(1),
  kind: z.enum(['table', 'detail']),
  title: z.string(),
  fields: z.array(UiField),
  rows: z.array(UiRow),
  /** Plain-language notes about what was withheld ("2 fields hidden for your role"). */
  notices: z.array(z.string().max(300)).max(10),
});
export type UiView = z.infer<typeof UiView>;

export const UiUnavailable = z.strictObject({
  version: z.literal(CONTRACT_VERSION),
  renderId: z.string().min(1),
  widget: z.string().min(1),
  kind: z.literal('unavailable'),
  title: z.string(),
  reason: z.string().max(300),
});
export type UiUnavailable = z.infer<typeof UiUnavailable>;

export const UiPayload = z.discriminatedUnion('kind', [UiView, UiUnavailable]);
export type UiPayload = z.infer<typeof UiPayload>;

/** What an agent's model may see of a payload: structure and `toModel` fields only, never capabilities. */
export function modelView(p: UiPayload): unknown {
  if (p.kind === 'unavailable') return { widget: p.widget, title: p.title, available: false, reason: p.reason };
  const keys = p.fields.filter((f) => f.toModel && f.treatment === 'clear').map((f) => f.key);
  return {
    widget: p.widget,
    title: p.title,
    available: true,
    rowCount: p.rows.length,
    rows: p.rows.map((r) => ({ id: r.id, ...Object.fromEntries(keys.map((k) => [k, r.values[k] ?? null])), actions: r.actions.map((a) => a.label) })),
    notices: p.notices,
  };
}

/** Outcome of an action, as every surface reports it. */
export const ActionOutcome = z.strictObject({
  outcome: z.enum(['executed', 'pending_approval', 'blocked', 'failed']),
  reason: z.string(),
  rule: z.string(),
  approvalId: z.string().optional(),
  result: z.unknown().optional(),
});
export type ActionOutcome = z.infer<typeof ActionOutcome>;
