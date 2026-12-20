// Who is talking to the assistant. The POC authenticates MCP clients with static development tokens
// that stand in for the customer's sign-in (the way the demo customer backend's user switch does);
// production replaces this with OAuth per the MCP authorization spec (docs/mcp.md, open questions).
// Tokens are compared in constant time and never logged.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Identity } from './gateway';

export const ACME_TENANT = 'aceb0000-0000-4000-8000-000000000001';

/** Local development only: Acme Bank's analyst and SOC lead, as in the demo customer app. */
export const DEV_USERS: Readonly<Record<string, Identity>> = {
  fct_mcp_dev_analyst_local_only: { tenantId: ACME_TENANT, userId: 'ana.analyst', role: 'analyst' },
  fct_mcp_dev_soc_lead_local_only: { tenantId: ACME_TENANT, userId: 'sam.soc-lead', role: 'soc-lead' },
};

const digest = (s: string) => createHash('sha256').update(s).digest();

export type Authenticate = (token: string | undefined) => Identity | undefined;

/** Looks a bearer token up in constant time (per entry), by its digest. */
export function tokenAuthenticator(users: Readonly<Record<string, Identity>>): Authenticate {
  const entries = Object.entries(users).map(([t, who]) => [digest(t), who] as const);
  return (token) => {
    if (token === undefined || token.length === 0 || token.length > 512) return undefined;
    const d = digest(token);
    let found: Identity | undefined;
    for (const [k, who] of entries) if (timingSafeEqual(k, d)) found = who;
    return found;
  };
}

/** `Authorization: Bearer <token>` → token. */
export function bearer(header: string | undefined): string | undefined {
  const m = /^Bearer ([\x21-\x7e]{1,512})$/.exec(header ?? '');
  return m?.[1];
}

const IDENTITY_KEYS = ['tenantId', 'userId', 'role'] as const;

/**
 * Extra users from `FACET_MCP_USERS` (JSON: token → { tenantId, userId, role }). Without it the
 * development users apply, unless `FACET_MCP_DEV_USERS=off`.
 */
export function usersFromEnv(env: NodeJS.ProcessEnv): Record<string, Identity> {
  const out: Record<string, Identity> = env.FACET_MCP_DEV_USERS === 'off' ? {} : { ...DEV_USERS };
  if (env.FACET_MCP_USERS === undefined || env.FACET_MCP_USERS === '') return out;
  const parsed = JSON.parse(env.FACET_MCP_USERS) as unknown;
  if (typeof parsed !== 'object' || parsed === null) throw new Error('FACET_MCP_USERS must be a JSON object');
  for (const [token, v] of Object.entries(parsed as Record<string, unknown>)) {
    const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
    if (token.length < 24 || !IDENTITY_KEYS.every((k) => typeof o[k] === 'string' && o[k] !== '')) {
      throw new Error('FACET_MCP_USERS: each token needs 24+ characters and a tenantId, userId and role');
    }
    out[token] = { tenantId: o.tenantId as string, userId: o.userId as string, role: o.role as string };
  }
  return out;
}
