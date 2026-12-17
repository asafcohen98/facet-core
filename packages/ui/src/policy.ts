// What the gateway decided an element may show this viewer (GET /v1/elements/:element). The data
// itself is already shaped server-side; the element uses this to explain, not to enforce.
import type { Explanation } from '@facet/runtime';
import type { Field, Resource } from '@facet/spec-parser';

export type FieldTreatmentView = 'clear' | 'masked' | 'hidden';

export interface ElementPolicyView {
  readonly decision: 'allow' | 'mask' | 'deny';
  readonly rule?: string;
  /** Plain-language reason for a deny, from the approved manifest. */
  readonly reason?: string;
  readonly fields?: Readonly<Record<string, FieldTreatmentView>>;
  readonly maxRows?: number;
  readonly export?: { readonly allowed: boolean };
  readonly copy?: { readonly allowed: boolean };
  readonly explain?: Explanation;
}

/** The text a masked value arrives as. */
export const MASKED_VALUE = '••••••';

/**
 * The resource as this viewer sees it: fields the policy hides or does not classify are dropped,
 * masked fields render as plain text (never as a link built from a masked value).
 */
export function resourceFor(resource: Resource, policy: ElementPolicyView | undefined): Resource {
  const treatments = policy?.fields;
  if (treatments === undefined) return resource;
  const visible = (f: Field): boolean => {
    const t = Object.hasOwn(treatments, f.path) ? treatments[f.path] : undefined;
    // A parent object is visible when any classified child is.
    return t === undefined ? Object.entries(treatments).some(([p, x]) => p.startsWith(`${f.path}.`) && x !== 'hidden') : t !== 'hidden';
  };
  const asText = ({ format: _format, ...f }: Field): Field => ({ ...f, kind: 'text' });
  const fields = resource.fields.filter(visible).map((f) => (treatments[f.path] === 'masked' ? asText(f) : f));
  return { ...resource, fields };
}

export const maskedFields = (policy: ElementPolicyView | undefined): string[] =>
  Object.entries(policy?.fields ?? {}).filter(([, t]) => t === 'masked').map(([p]) => p);
