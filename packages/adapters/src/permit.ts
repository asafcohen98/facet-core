// A live policy engine behind the AuthAdapter: a Permit.io PDP (the container the company runs next to
// the proxy). The IdP says who the user is; Permit decides each permission on every call, from the
// roles and relationships the company manages in Permit. A permission `invoices:read` is asked as
// action `read` on resource type `invoices`, in the user's tenant. Anything but `allow: true` denies.
import { cerbosTarget as permissionTarget } from './cerbos';
import type { PolicyEngine } from './opa';

export interface PermitOptions {
  /** The PDP's base URL, e.g. http://permit-pdp:7766 (on the private network next to the proxy). */
  readonly url: string;
  /** The Permit environment API key, sent as a bearer token. */
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

export function createPermitPolicy(o: PermitOptions): PolicyEngine {
  if (o.apiKey.trim() === '') throw new Error('Permit needs an API key');
  const doFetch = o.fetch ?? fetch;
  return {
    // Roles stay the IdP's and Permit's own; Cordon only asks for decisions.
    roles: () => Promise.resolve(undefined),
    async check(p, permission, resource) {
      const denied = { allow: false, reason: `Your organisation's policy does not grant ${permission}.` };
      const target = permissionTarget(permission);
      if (target === undefined) return denied;
      const body = {
        user: { key: p.userId, attributes: { ...p.attributes, roles: [...p.roles] } },
        action: target.action,
        resource: { type: resource?.type ?? target.kind, ...(resource === undefined ? {} : { key: resource.id }), tenant: p.tenantId },
        context: {},
      };
      let allow: unknown;
      try {
        const res = await doFetch(new URL('/allowed', o.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${o.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(o.timeoutMs ?? 2000),
          redirect: 'error',
        });
        if (!res.ok) throw new Error(`Permit answered HTTP ${String(res.status)}`);
        allow = ((await res.json()) as { allow?: unknown }).allow;
      } catch {
        return { allow: false, reason: 'The policy engine is not answering, so this is denied.' };
      }
      return allow === true ? { allow: true } : denied;
    },
  };
}
