// A live policy engine behind the AuthAdapter: Open Policy Agent over its REST data API. The IdP says who
// the user is; OPA says, on every call, which roles they hold now and whether a permission is allowed.
// So a role taken away in the company's policy applies to the very next render or click, without waiting
// for a new token. Anything other than a clear answer denies (fail closed).
import type { AuthAdapter, Principal } from './types';

export interface OpaOptions {
  /** OPA's base URL, e.g. http://opa:8181 (keep it on the private network next to the proxy). */
  readonly url: string;
  /** The Rego package with the `roles` and `allow` rules. Default `cordon` (data.cordon.roles, data.cordon.allow). */
  readonly package?: string;
  /** Sent as a bearer token when OPA runs with --authentication=token. */
  readonly token?: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

export interface PolicyEngine {
  /** The user's roles now. `undefined` keeps the roles from the token. */
  roles(principal: Principal): Promise<readonly string[] | undefined>;
  check: AuthAdapter['check'];
}

export function createOpaPolicy(o: OpaOptions): PolicyEngine {
  const pkg = (o.package ?? 'cordon').replace(/\./g, '/');
  if (!/^[a-z][a-z0-9_/]*$/.test(pkg)) throw new Error(`not a Rego package path: ${o.package ?? ''}`);
  const doFetch = o.fetch ?? fetch;
  const query = async (rule: string, input: unknown): Promise<unknown> => {
    const res = await doFetch(new URL(`/v1/data/${pkg}/${rule}`, o.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(o.token === undefined ? {} : { authorization: `Bearer ${o.token}` }) },
      body: JSON.stringify({ input }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 2000),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`OPA answered HTTP ${String(res.status)}`);
    return ((await res.json()) as { result?: unknown }).result;
  };
  const user = (p: Principal) => ({ id: p.userId, tenant: p.tenantId, roles: [...p.roles], attributes: { ...p.attributes } });

  return {
    async roles(p) {
      let r: unknown;
      try {
        r = await query('roles', { user: user(p) });
      } catch {
        return []; // unreachable or broken policy: least privilege
      }
      if (r === undefined) return undefined;
      return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];
    },
    async check(p, permission, resource) {
      let r: unknown;
      try {
        r = await query('allow', { user: user(p), permission, ...(resource === undefined ? {} : { resource }) });
      } catch {
        return { allow: false, reason: 'The policy engine is not answering, so this is denied.' };
      }
      if (r === true) return { allow: true };
      if (typeof r === 'object' && r !== null && (r as { allow?: unknown }).allow === true) return { allow: true };
      const reason = typeof r === 'object' && r !== null && typeof (r as { reason?: unknown }).reason === 'string' ? (r as { reason: string }).reason.slice(0, 300) : `Your organisation's policy does not grant ${permission}.`;
      return { allow: false, reason };
    },
  };
}

/** Identity from one adapter (the IdP), roles and decisions from a live policy engine. */
export function withPolicy(identity: AuthAdapter, policy: PolicyEngine): AuthAdapter {
  return {
    async verify(token) {
      const p = await identity.verify(token);
      const roles = await policy.roles(p);
      if (roles === undefined) return p;
      return { ...p, roles };
    },
    check: (p, permission, resource) => policy.check(p, permission, resource),
  };
}
