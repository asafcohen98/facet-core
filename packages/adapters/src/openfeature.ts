// FlagsAdapter over OpenFeature (CNCF): any provider plugs in (flagd, LaunchDarkly, Statsig, Unleash…).
// The evaluation context carries the user as `targetingKey` and the tenant as `tenant`, so the company's
// own targeting rules decide. A flag that errors or is unknown evaluates to false (fail closed).
import { OpenFeature, ProviderEvents, type Client, type Provider } from '@openfeature/server-sdk';
import type { FlagsAdapter } from './types';

export function openFeatureFlags(client: Client): FlagsAdapter {
  return {
    async evaluate({ tenantId, userId }, keys) {
      const ctx = { targetingKey: userId, tenant: tenantId };
      const values = await Promise.all(keys.map((k) => client.getBooleanValue(k, false, ctx).catch(() => false)));
      return Object.fromEntries(keys.map((k, i) => [k, values[i] === true]));
    },
    onChange(listener) {
      const handler = () => listener();
      client.addHandler(ProviderEvents.ConfigurationChanged, handler);
      return () => client.removeHandler(ProviderEvents.ConfigurationChanged, handler);
    },
  };
}

/** Registers a provider under its own domain and returns the adapter, once the provider is ready. */
export async function createOpenFeatureFlags(provider: Provider, domain = 'facet'): Promise<FlagsAdapter & { client: Client }> {
  await OpenFeature.setProviderAndWait(domain, provider);
  const client = OpenFeature.getClient(domain);
  return { ...openFeatureFlags(client), client };
}

/**
 * A flagd flag definition file where each boolean flag is on for a list of tenants. The demo writes this
 * file to flip flags; flagd's in-process provider picks the change up.
 */
export function flagdDocument(state: Readonly<Record<string, Readonly<Record<string, boolean>>>>): unknown {
  const flags = new Set<string>();
  for (const f of Object.values(state)) for (const k of Object.keys(f)) flags.add(k);
  const doc: Record<string, unknown> = {};
  for (const k of [...flags].sort()) {
    const on = Object.entries(state).filter(([, f]) => f[k] === true).map(([t]) => t).sort();
    doc[k] = {
      state: 'ENABLED',
      variants: { on: true, off: false },
      defaultVariant: 'off',
      targeting: { if: [{ in: [{ var: 'tenant' }, on] }, 'on', 'off'] },
    };
  }
  return { $schema: 'https://flagd.dev/schema/v0/flags.json', flags: doc };
}
