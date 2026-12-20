// Production configuration from the environment: connecting Cordon to the company's own IdP.
import { readFileSync } from 'node:fs';
import type { OidcAuthOptions } from '@facet/adapters';

type Env = Readonly<Record<string, string | undefined>>;

const required = (env: Env, k: string): string => {
  const v = env[k]?.trim();
  if (v === undefined || v === '') throw new Error(`${k} is required when FACET_AUTH=oidc`);
  return v;
};
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** role → permissions, from a JSON file such as `{ "support": ["invoices:read", "refunds:create"] }`. */
export function parsePermissions(json: string): Record<string, string[]> {
  const raw: unknown = JSON.parse(json);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('permissions: expected an object of role → permission list');
  const out: Record<string, string[]> = {};
  for (const [role, perms] of Object.entries(raw)) {
    if (!Array.isArray(perms) || !perms.every((p) => typeof p === 'string')) throw new Error(`permissions.${role}: expected a list of permission names`);
    out[role] = perms as string[];
  }
  return out;
}

/**
 * FACET_OIDC_ISSUER, FACET_OIDC_AUDIENCE (comma-separated) and FACET_OIDC_PERMISSIONS (a JSON file) are
 * required. Optional: FACET_OIDC_TENANT_CLAIM, FACET_OIDC_ROLES_CLAIM, FACET_OIDC_ATTRIBUTES (comma-separated),
 * FACET_OIDC_SCOPES_ARE_PERMISSIONS=1, FACET_OIDC_FIXED_TENANT (one organisation), FACET_OIDC_JWKS_URI, FACET_OIDC_ALLOW_INSECURE=1 (local http IdPs only).
 */
export function oidcOptionsFromEnv(env: Env, readFile: (path: string) => string = (p) => readFileSync(p, 'utf8')): OidcAuthOptions {
  const audience = list(required(env, 'FACET_OIDC_AUDIENCE'));
  const attributes = list(env.FACET_OIDC_ATTRIBUTES);
  return {
    issuer: required(env, 'FACET_OIDC_ISSUER'),
    audience: audience.length === 1 ? (audience[0] ?? '') : audience,
    permissions: parsePermissions(readFile(required(env, 'FACET_OIDC_PERMISSIONS'))),
    claims: {
      ...(env.FACET_OIDC_TENANT_CLAIM === undefined ? {} : { tenant: env.FACET_OIDC_TENANT_CLAIM }),
      ...(env.FACET_OIDC_ROLES_CLAIM === undefined ? {} : { roles: env.FACET_OIDC_ROLES_CLAIM }),
      ...(attributes.length === 0 ? {} : { attributes }),
    },
    scopesArePermissions: env.FACET_OIDC_SCOPES_ARE_PERMISSIONS === '1',
    ...(env.FACET_OIDC_FIXED_TENANT === undefined ? {} : { fixedTenant: env.FACET_OIDC_FIXED_TENANT }),
    allowInsecure: env.FACET_OIDC_ALLOW_INSECURE === '1',
    ...(env.FACET_OIDC_JWKS_URI === undefined ? {} : { jwksUri: env.FACET_OIDC_JWKS_URI }),
  };
}
