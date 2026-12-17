import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Halvard API keys. Each key belongs to exactly one customer organisation.
 * The defaults are public demo values for local use only; set HALVARD_API_KEYS elsewhere.
 */
export const DEMO_API_KEYS: Readonly<Record<string, string>> = {
  'acme-bank': 'hv_demo_acme_bank_local_only',
  'borealis-cu': 'hv_demo_borealis_local_only',
};

/** Parses "org=key,org=key". Throws on malformed input so a bad deploy fails at boot. */
export function parseApiKeys(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const eq = pair.indexOf('=');
    if (eq <= 0 || eq === pair.length - 1) throw new Error('HALVARD_API_KEYS must look like org=key,org=key');
    out[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return out;
}

const digest = (s: string) => createHash('sha256').update(s).digest();

export interface KeyRing {
  /** Returns the org a bearer token belongs to, or undefined. */
  resolve(token: string): string | undefined;
}

/** Compares against every key in constant time per key, so timing does not reveal which org matched. */
export function createKeyRing(keys: Readonly<Record<string, string>>): KeyRing {
  const entries = Object.entries(keys).map(([org, key]) => ({ org, hash: digest(key) }));
  return {
    resolve(token) {
      const h = digest(token);
      let match: string | undefined;
      for (const e of entries) if (timingSafeEqual(h, e.hash)) match = e.org;
      return match;
    },
  };
}

/** Extracts the token from "Authorization: Bearer <token>". */
export function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const m = /^Bearer ([\x21-\x7e]{1,512})$/.exec(header);
  return m?.[1];
}
