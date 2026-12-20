// Which Acme user is signed in. A dev switch (?as=) stands in for Acme's own login.
export type AcmeUser = 'analyst' | 'soc-lead';
export const NAMES: Record<AcmeUser, string> = { analyst: 'Ana (SOC analyst)', 'soc-lead': 'Sam (SOC lead)' };
export const SESSION_URL = '/acme/facet-session';

export function currentUser(search: string): AcmeUser {
  return new URLSearchParams(search).get('as') === 'soc-lead' ? 'soc-lead' : 'analyst';
}

/** Fixed clock for screenshots (?now=<epoch ms>); otherwise live. */
export function fixedNow(search: string): number | undefined {
  const v = new URLSearchParams(search).get('now');
  return v !== null && /^\d+$/.test(v) ? Number(v) : undefined;
}

/** Element version the embed asks for (?version=1.0.0 or ?version=current); default: the generated pin. */
export function requestedVersion(search: string): string | undefined {
  const v = new URLSearchParams(search).get('version');
  return v !== null && /^(current|\d+\.\d+\.\d+)$/.test(v) ? v : undefined;
}
