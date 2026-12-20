// The demo company's stack, wired for the live harness: mock IdP/policy engine, OpenFeature flags (flagd
// file source in the running demo, an in-memory OpenFeature provider in tests), the billing backend, and
// the controls the harness uses to switch roles and flags, reset, and tamper with the log.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createMockAuth, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_TENANTS, DEMO_USERS, flagdDocument, type BackendAdapter, type FlagsAdapter, type MockAuth } from '@facet/adapters';
import { createEngine, createMemoryStore, generatePem, loadSigningKeys, type AuditEntry, type Engine, type MemoryStore } from '@facet/engine';
import { loadManifest } from '@facet/manifest';

export interface DemoState {
  readonly tenants: readonly { id: string; name: string; flags: Readonly<Record<string, boolean>> }[];
  readonly users: readonly { id: string; name: string; tenantId: string; roles: readonly string[] }[];
  readonly roles: readonly string[];
}

export interface Demo {
  readonly manifestText: string;
  state(): DemoState;
  tokenFor(userId: string): Promise<string>;
  setRoles(userId: string, roles: readonly string[]): void;
  setFlag(tenant: string, flag: string, value: boolean): Promise<void>;
  reset(): Promise<void>;
  tamper(tenant: string, seq: number): boolean;
  subscribe(listener: (e: AuditEntry) => void): () => void;
}

export interface DemoStackOptions {
  readonly manifestText: string;
  readonly backend: BackendAdapter & { reset?: () => void | Promise<void> };
  /** Builds the FlagsAdapter; `write` updates the company's flag source (flagd file, or memory). */
  readonly flags: { adapter: FlagsAdapter; write: (state: Readonly<Record<string, Readonly<Record<string, boolean>>>>) => Promise<void> };
}

export async function createDemoStack(o: DemoStackOptions): Promise<{ engine: Engine; demo: Demo }> {
  const manifest = loadManifest(o.manifestText);
  const auth: MockAuth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
  const flagState: Record<string, Record<string, boolean>> = structuredClone(DEMO_FLAGS) as Record<string, Record<string, boolean>>;
  await o.flags.write(flagState);
  const { privatePem, publicPem } = generatePem();
  const store: MemoryStore = createMemoryStore();
  const engine = createEngine({ manifest, auth, flags: o.flags.adapter, backend: o.backend, keys: await loadSigningKeys(privatePem, publicPem), store });

  const demo: Demo = {
    manifestText: o.manifestText,
    state: () => ({
      tenants: DEMO_TENANTS.map((t) => ({ ...t, flags: { ...(flagState[t.id] ?? {}) } })),
      users: auth.users().map((u) => ({ id: u.id, name: u.name, tenantId: u.tenantId, roles: [...u.roles] })),
      roles: Object.keys(DEMO_PERMISSIONS),
    }),
    tokenFor: (u) => auth.tokenFor(u),
    setRoles: (u, roles) => auth.setRoles(u, roles.filter((r) => Object.hasOwn(DEMO_PERMISSIONS, r))),
    async setFlag(tenant, flag, value) {
      if (!manifest.flags.includes(flag) || !DEMO_TENANTS.some((t) => t.id === tenant)) return;
      (flagState[tenant] ??= {})[flag] = value;
      await o.flags.write(flagState);
    },
    async reset() {
      for (const u of DEMO_USERS) auth.setRoles(u.id, u.roles);
      for (const [t, f] of Object.entries(DEMO_FLAGS)) flagState[t] = { ...f };
      await o.flags.write(flagState);
      await o.backend.reset?.();
      store.clear();
    },
    tamper: (tenant, seq) => store.tamper(tenant, seq),
    subscribe: (l) => store.subscribe(l),
  };
  return { engine, demo };
}

/** Writes the flag state as a flagd flag-definition file (the company's flag source in the demo). */
export function flagdFileWriter(path: string) {
  return async (state: Readonly<Record<string, Readonly<Record<string, boolean>>>>) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(flagdDocument(state), null, 2));
  };
}

export { loadManifest };
