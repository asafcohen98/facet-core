// Rules a customer organisation adds on top of the vendor's manifest. They can only narrow what the
// manifest allows, never widen it: hide a field the manifest shows, send an action to approval sooner,
// keep an action from AI agents, or turn an action off. Anything a tenant rule cannot make stricter is
// ignored, so a mistaken or hostile entry can never open up access.
import { z } from 'zod';

const key = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const ref = z.string().regex(/^[a-z][a-z0-9_]{0,63}\.[A-Za-z_][A-Za-z0-9_]{0,79}$/);

export const TenantActionRules = z.strictObject({
  /** Off for this organisation. */
  off: z.boolean().optional(),
  /** Approval when this input is above the value, e.g. { input: amount, above: 250 }. */
  approvalAbove: z.strictObject({ input: key, above: z.number() }).optional(),
  /** What AI agents acting for its people may do; only stricter than the manifest takes effect. */
  agents: z.enum(['approval', 'never']).optional(),
});
export type TenantActionRules = z.infer<typeof TenantActionRules>;

export const TenantRules = z.strictObject({
  /** `widget.field` → hidden for this organisation. */
  hide: z.array(ref).max(200).default([]),
  /** `widget.action` → rules. */
  actions: z.record(ref, TenantActionRules).default({}),
});
export type TenantRules = z.infer<typeof TenantRules>;

/** Where an organisation's rules come from: configuration today, its own admins later. */
export interface TenantRulesSource {
  get(tenantId: string): Promise<TenantRules | undefined>;
}

/** Rules for every organisation from one JSON document: { "<tenant>": { hide: [...], actions: {...} } }. */
export function tenantRulesFromJson(text: string): TenantRulesSource {
  const raw = JSON.parse(text) as unknown;
  const parsed = z.record(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/), TenantRules).safeParse(raw);
  if (!parsed.success) throw new Error(`tenant rules: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const all = parsed.data;
  return { get: async (t) => (Object.hasOwn(all, t) ? all[t] : undefined) };
}

const AGENT_ORDER = { allow: 0, approval: 1, never: 2 } as const;
/** The stricter of the manifest's setting and the organisation's. */
export const stricterAgents = (manifest: 'allow' | 'approval' | 'never', tenant: 'approval' | 'never' | undefined): 'allow' | 'approval' | 'never' =>
  tenant === undefined || AGENT_ORDER[tenant] <= AGENT_ORDER[manifest] ? manifest : tenant;
