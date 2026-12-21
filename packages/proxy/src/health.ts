// What the admin console's Integrations page checks: each part of the company's stack Cordon depends on,
// and whether it answers now. Each check is cheap (one request with a short timeout, or a local read) and
// reports in words an admin can act on. Nothing here returns a secret, a header or a response body.
import { verifyChain, type Engine, type HealthCheck, type Store } from '@facet/engine';

const PROBE_TIMEOUT_MS = 2500;

/** One GET with a short timeout. Any answer below 500 counts: the service is there and talking. */
export async function probe(url: string, fetchImpl: typeof fetch = fetch): Promise<{ status: 'ok' | 'down'; detail: string }> {
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    return { status: 'down', detail: 'The configured address is not a valid URL.' };
  }
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: 'manual' });
    return res.status < 500 ? { status: 'ok', detail: `${host} answered (HTTP ${String(res.status)}).` } : { status: 'down', detail: `${host} answered with HTTP ${String(res.status)}.` };
  } catch {
    return { status: 'down', detail: `${host} did not answer.` };
  }
}

export interface HealthChecksOptions {
  readonly identity: { readonly kind: string; readonly url?: string };
  readonly policy: { readonly kind: string; readonly url?: string };
  readonly flags: { readonly kind: string; readonly url?: string };
  readonly backendUrl: string;
  readonly store: { readonly kind: string; readonly store: Store };
  /** Where single use of capabilities is checked: the store, or Redis (shared by every instance). */
  readonly capabilities?: 'store' | 'redis';
  readonly engine: Engine;
  readonly fetchImpl?: typeof fetch;
}

const configured = (url: string | undefined, f: typeof fetch | undefined, local: string) =>
  url === undefined ? Promise.resolve({ status: 'ok' as const, detail: local }) : probe(url, f);

export function healthChecks(o: HealthChecksOptions): HealthCheck[] {
  return [
    { id: 'identity', name: 'Sign-in provider', kind: o.identity.kind, check: () => configured(o.identity.url, o.fetchImpl, 'Runs inside Cordon.') },
    { id: 'policy', name: 'Policy engine', kind: o.policy.kind, check: () => configured(o.policy.url, o.fetchImpl, 'Runs inside Cordon.') },
    { id: 'flags', name: 'Feature flags', kind: o.flags.kind, check: () => configured(o.flags.url, o.fetchImpl, 'Read from a local flag source.') },
    { id: 'backend', name: 'Company backend', kind: 'REST API', check: () => probe(o.backendUrl, o.fetchImpl) },
    {
      id: 'audit', name: 'Activity log store', kind: o.store.kind,
      async check() {
        const all = await o.store.store.listAudit('_cordon');
        const v = verifyChain(all, '_cordon');
        if (!v.ok) return { status: 'down', detail: `The rules history no longer verifies at entry ${String(v.brokenAt)}.` };
        return o.store.kind === 'In memory'
          ? { status: 'warn', detail: 'Kept in memory, so the log is lost when Cordon restarts. Set FACET_STORE=postgres for a pilot.' }
          : { status: 'ok', detail: `Readable; the rules history (${String(v.count)} entries) verifies.` };
      },
    },
    {
      // Single use and approvals must be shared by every Cordon instance, or a capability could run once per instance.
      id: 'single-use', name: 'Single-use actions', kind: o.capabilities === 'redis' ? 'Redis' : o.store.kind,
      async check() {
        return o.capabilities !== 'redis' && o.store.kind === 'In memory'
          ? { status: 'warn', detail: 'Checked inside this Cordon server only: safe while one server runs. Set FACET_STORE=postgres (or Redis) before running more than one.' }
          : { status: 'ok', detail: 'Checked in a store every Cordon server shares.' };
      },
    },
    {
      id: 'keys', name: 'Signing keys', kind: 'Ed25519',
      async check() {
        const n = o.engine.jwks().keys.length;
        return n > 0 ? { status: 'ok', detail: n === 1 ? 'One key in use.' : `${String(n)} keys accepted (a rotation is in progress).` } : { status: 'down', detail: 'No signing key is loaded.' };
      },
    },
  ];
}
