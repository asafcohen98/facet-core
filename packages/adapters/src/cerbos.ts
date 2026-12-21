// A live policy engine behind the AuthAdapter: a Cerbos PDP over its REST API. The IdP says who the
// user is and which roles they hold; Cerbos decides each permission on every call, with the company's
// resource policies (and derived roles). A permission `invoices:read` is asked as action `read` on a
// resource of kind `invoices`. Anything other than a clear EFFECT_ALLOW denies (fail closed).
import { randomUUID } from 'node:crypto';
import type { PolicyEngine } from './opa';
import type { Principal } from './types';

export interface CerbosOptions {
  /** The PDP's base URL, e.g. http://cerbos:3592 (keep it on the private network next to the proxy). */
  readonly url: string;
  /** Sends the tenant as the Cerbos scope of principal and resource, for per-tenant policies. */
  readonly tenantScope?: boolean;
  /** Policy version to ask for. Default: Cerbos' own default. */
  readonly policyVersion?: string;
  /** Extra headers, e.g. for a PDP behind an authenticating gateway. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/** `invoices:read` → kind `invoices`, action `read`; a permission without a colon is an action on kind `cordon`. */
export function cerbosTarget(permission: string): { kind: string; action: string } | undefined {
  const i = permission.indexOf(':');
  const [kind, action] = i < 0 ? ['cordon', permission] : [permission.slice(0, i), permission.slice(i + 1)];
  return NAME.test(kind) && NAME.test(action) ? { kind, action } : undefined;
}

export function createCerbosPolicy(o: CerbosOptions): PolicyEngine {
  const doFetch = o.fetch ?? fetch;
  const scope = (p: Principal) => (o.tenantScope === true ? { scope: p.tenantId } : {});
  const version = o.policyVersion === undefined ? {} : { policyVersion: o.policyVersion };
  return {
    // Roles stay the IdP's; Cerbos derives what it needs from them.
    roles: () => Promise.resolve(undefined),
    async check(p, permission, resource) {
      const denied = { allow: false, reason: `Your organisation's policy does not grant ${permission}.` };
      const target = cerbosTarget(permission);
      if (target === undefined) return denied;
      const body = {
        requestId: randomUUID(),
        principal: { id: p.userId, roles: p.roles.length === 0 ? ['user'] : [...p.roles], attr: { ...p.attributes, tenant: p.tenantId }, ...scope(p), ...version },
        resources: [{
          actions: [target.action],
          resource: { kind: resource?.type ?? target.kind, id: resource?.id ?? '_', attr: { tenant: p.tenantId }, ...scope(p), ...version },
        }],
      };
      let effect: unknown;
      try {
        const res = await doFetch(new URL('/api/check/resources', o.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...o.headers },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(o.timeoutMs ?? 2000),
          redirect: 'error',
        });
        if (!res.ok) throw new Error(`Cerbos answered HTTP ${String(res.status)}`);
        const json = (await res.json()) as { results?: Array<{ actions?: Record<string, unknown> }> };
        effect = json.results?.[0]?.actions?.[target.action];
      } catch {
        return { allow: false, reason: 'The policy engine is not answering, so this is denied.' };
      }
      return effect === 'EFFECT_ALLOW' ? { allow: true } : denied;
    },
  };
}
