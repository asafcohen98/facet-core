// Flag providers: the demo's, OpenFeature (any provider: flagd, LaunchDarkly, Statsig, Unleash…), and a
// plain HTTP endpoint. Unknown flag, error, timeout or an answer that is not a boolean: false.
import { ProviderEvents, type Client } from '@openfeature/server-sdk';
import type { FlagsAdapter } from '../types';
import { postJson, requireUrl } from './http';
import { DEFAULT_PROVIDER_TIMEOUT_MS, type FlagProvider } from './types';

/** The demo: the existing FlagsAdapter (the mocked company's flags), one key at a time. */
export function createDemoFlagProvider(flags: FlagsAdapter): FlagProvider {
  return {
    async evaluate(key, ctx) {
      try {
        return (await flags.evaluate({ tenantId: ctx.tenantId, userId: ctx.sub }, [key]))[key] === true;
      } catch {
        return false;
      }
    },
    ...(flags.onChange === undefined ? {} : { onChange: flags.onChange.bind(flags) }),
  };
}

/** OpenFeature: the context carries `targetingKey` (the user), `tenantId` and `roles`. */
export function createOpenFeatureFlagProvider(client: Client): FlagProvider {
  return {
    async evaluate(key, ctx) {
      try {
        return (await client.getBooleanValue(key, false, { targetingKey: ctx.sub, tenantId: ctx.tenantId, roles: [...ctx.roles] })) === true;
      } catch {
        return false;
      }
    },
    onChange(listener) {
      const h = () => listener();
      client.addHandler(ProviderEvents.ConfigurationChanged, h);
      return () => client.removeHandler(ProviderEvents.ConfigurationChanged, h);
    },
  };
}

export interface HttpFlagOptions {
  /** POST { key, context: { targetingKey, tenantId, roles } } → { value: boolean } (or { enabled }). */
  readonly url: string;
  readonly bearer?: string;
  readonly hmacSecret?: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

export function createHttpFlagProvider(o: HttpFlagOptions): FlagProvider {
  const url = requireUrl(o.url, 'the flag URL');
  const timeoutMs = o.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  return {
    async evaluate(key, ctx) {
      try {
        const r = (await postJson({ url, timeoutMs, ...(o.bearer === undefined ? {} : { bearer: o.bearer }), ...(o.hmacSecret === undefined ? {} : { hmacSecret: o.hmacSecret }), ...(o.fetch === undefined ? {} : { fetch: o.fetch }) },
          { key, context: { targetingKey: ctx.sub, tenantId: ctx.tenantId, roles: [...ctx.roles] } })) as { value?: unknown; enabled?: unknown } | null;
        return r?.value === true || (r?.value === undefined && r?.enabled === true);
      } catch {
        return false;
      }
    },
  };
}
