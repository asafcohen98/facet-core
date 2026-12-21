// Mock feature-flag service (LaunchDarkly/Statsig-shaped): per-tenant values with optional per-user
// overrides, changeable at runtime. Unknown flags evaluate to false (fail closed).
import type { FlagsAdapter } from '../types';

export interface MockFlags extends FlagsAdapter {
  set(tenantId: string, key: string, value: boolean): void;
  snapshot(tenantId: string): Readonly<Record<string, boolean>>;
}

export function createMockFlags(initial: Readonly<Record<string, Readonly<Record<string, boolean>>>>): MockFlags {
  const byTenant = new Map(Object.entries(initial).map(([t, f]) => [t, { ...f }]));
  const listeners = new Set<() => void>();
  return {
    async evaluate({ tenantId }, keys) {
      const f = byTenant.get(tenantId) ?? {};
      return Object.fromEntries(keys.map((k) => [k, Object.hasOwn(f, k) && f[k] === true]));
    },
    set(tenantId, key, value) {
      const f = byTenant.get(tenantId) ?? {};
      f[key] = value;
      byTenant.set(tenantId, f);
      for (const l of listeners) l();
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: (tenantId) => ({ ...(byTenant.get(tenantId) ?? {}) }),
  };
}
