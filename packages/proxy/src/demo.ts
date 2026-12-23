// The demo company's stack, wired for the live harness: mock IdP/policy engine, OpenFeature flags (flagd
// file source in the running demo, an in-memory OpenFeature provider in tests), the billing backend, and
// the controls the harness uses to switch roles and flags, reset, and tamper with the log.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createMockAuth, DEMO_FLAGS, DEMO_OPERATOR_PERMISSIONS, DEMO_OPERATORS, DEMO_PERMISSIONS, DEMO_TENANTS, DEMO_USERS, flagdDocument, type BackendAdapter, type FlagsAdapter, type MockAuth } from '@facet/adapters';
import { healthChecks } from './health';
import { createAdminReads, createEngine, createLatencyBook, type LatencyBook, createManifestGovernance, createMemoryStore, createWidgetChecks, type WidgetChecks, generatePem, loadSigningKeys, type AuditEntry, type AdminReads, type Engine, type ManifestGovernance, type MemoryStore } from '@facet/engine';
import { checkManifest, loadManifest, type Manifest } from '@facet/manifest';
import { parse as parseYaml } from 'yaml';

export interface DemoState {
  readonly tenants: readonly { id: string; name: string; flags: Readonly<Record<string, boolean>> }[];
  readonly users: readonly { id: string; name: string; tenantId: string; roles: readonly string[] }[];
  readonly roles: readonly string[];
}

export interface Demo {
  /** The backend's OpenAPI description (the console's contract check), when one is configured. */
  readonly openapiText?: string;
  /** The manifest in force, as text. */
  manifestText(): string;
  state(): DemoState;
  tokenFor(userId: string): Promise<string>;
  setRoles(userId: string, roles: readonly string[]): void;
  setFlag(tenant: string, flag: string, value: boolean): Promise<void>;
  /** The flags as the proxy reads them right now (flagd picks up a change after a few seconds). */
  effectiveFlags(tenant: string): Promise<Readonly<Record<string, boolean>>>;
  reset(): Promise<void>;
  tamper(tenant: string, seq: number): boolean;
  subscribe(listener: (e: AuditEntry) => void): () => void;
}

export interface DemoStackOptions {
  readonly manifestText: string;
  readonly openapiText?: string;
  /** The backend's address, for the health check. */
  readonly backendUrl?: string;
  readonly backend: BackendAdapter & { reset?: () => void | Promise<void> };
  /** Builds the FlagsAdapter; `write` updates the company's flag source (flagd file, or memory). */
  readonly flags: { adapter: FlagsAdapter; write: (state: Readonly<Record<string, Readonly<Record<string, boolean>>>>) => Promise<void> };
}

export async function createDemoStack(o: DemoStackOptions): Promise<{ engine: Engine; demo: Demo; governance: ManifestGovernance; adminReads: AdminReads; latency: LatencyBook; widgetChecks: WidgetChecks }> {
  const original = loadManifest(o.manifestText);
  let current: { text: string; manifest: Manifest } = { text: o.manifestText, manifest: original };
  const auth: MockAuth = await createMockAuth({ users: [...DEMO_USERS, ...DEMO_OPERATORS], permissions: { ...DEMO_PERMISSIONS, ...DEMO_OPERATOR_PERMISSIONS } });
  const flagState: Record<string, Record<string, boolean>> = structuredClone(DEMO_FLAGS) as Record<string, Record<string, boolean>>;
  await o.flags.write(flagState);
  const { privatePem, publicPem } = generatePem();
  const store: MemoryStore = createMemoryStore();
  const keys = await loadSigningKeys(privatePem, publicPem);
  const engine = createEngine({ manifest: original, manifestText: o.manifestText, auth, flags: o.flags.adapter, backend: o.backend, keys, store });
  const tenantIds = DEMO_TENANTS.map((t) => t.id);
  // Manifest changes go through governance: proposed by one operator, approved by another.
  const spec = o.openapiText === undefined ? undefined : (parseYaml(o.openapiText, { maxAliasCount: 0 }) as unknown);
  const governance = createManifestGovernance({
    engine, auth, store, initialText: o.manifestText, tenants: () => tenantIds, surface: 'console',
    ...(spec === undefined ? {} : { check: (m: Manifest) => checkManifest(m, spec).filter((f) => f.level === 'error').map((f) => `${f.path}: ${f.message}`) }),
  });
  await governance.init();
  const widgetChecks = createWidgetChecks({ auth, store, surface: 'console' });
  const latency = createLatencyBook();
  const adminReads = createAdminReads({
    auth, store, tenants: () => tenantIds, latency, manifest: () => engine.currentManifest(), manifestHash: () => engine.manifestHash(), keys,
    checks: healthChecks({
      identity: { kind: 'Demo sign-in' }, policy: { kind: 'Demo roles' }, flags: { kind: 'OpenFeature (flagd file)' },
      backendUrl: o.backendUrl ?? 'http://127.0.0.1:4200', store: { kind: 'In memory', store }, engine,
    }),
  });
  engine.onChange((e) => {
    if (e.reason !== 'manifest') return;
    void governance.current().then((c) => { if (c.text !== '' && c.text !== current.text) current = { text: c.text, manifest: loadManifest(c.text) }; });
  });
  // Reset puts the original back without asking anyone: it is the harness, not an operator.
  const HARNESS = { userId: 'harness@console', roles: [] as string[] };

  const demo: Demo = {
    ...(o.openapiText === undefined ? {} : { openapiText: o.openapiText }),
    manifestText: () => current.text,
    state: () => ({
      // Every flag the manifest in force asks about, off unless the company's flag source says otherwise.
      tenants: DEMO_TENANTS.map((t) => ({ ...t, flags: Object.fromEntries(current.manifest.flags.map((f) => [f, flagState[t.id]?.[f] ?? false])) })),
      users: auth.users().map((u) => ({ id: u.id, name: u.name, tenantId: u.tenantId, roles: [...u.roles] })),
      roles: Object.keys(DEMO_PERMISSIONS),
    }),
    tokenFor: (u) => auth.tokenFor(u),
    setRoles(u, roles) {
      auth.setRoles(u, roles.filter((r) => Object.hasOwn(DEMO_PERMISSIONS, r)));
      const tenant = auth.users().find((x) => x.id === u)?.tenantId;
      if (tenant !== undefined) engine.notifyChange('policy', tenant);
    },
    async setFlag(tenant, flag, value) {
      if (!current.manifest.flags.includes(flag) || !DEMO_TENANTS.some((t) => t.id === tenant)) return;
      (flagState[tenant] ??= {})[flag] = value;
      await o.flags.write(flagState);
    },
    effectiveFlags: (tenant) => o.flags.adapter.evaluate({ tenantId: tenant, userId: 'harness' }, current.manifest.flags),
    async reset() {
      for (const u of DEMO_USERS) auth.setRoles(u.id, u.roles);
      for (const [t, f] of Object.entries(DEMO_FLAGS)) flagState[t] = { ...f };
      await o.flags.write(flagState);
      await o.backend.reset?.();
      if (current.text !== o.manifestText) {
        await engine.updateManifest(original, { text: o.manifestText, actor: HARNESS, surface: 'console', tenants: [] });
        current = { text: o.manifestText, manifest: original };
      }
      store.clear();
      await governance.init();
    },
    tamper: (tenant, seq) => store.tamper(tenant, seq),
    subscribe: (l) => store.subscribe(l),
  };
  return { engine, demo, governance, adminReads, latency, widgetChecks };
}

/** Writes the flag state as a flagd flag-definition file (the company's flag source in the demo). */
export function flagdFileWriter(path: string) {
  return async (state: Readonly<Record<string, Readonly<Record<string, boolean>>>>) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(flagdDocument(state), null, 2));
  };
}

export { loadManifest };
