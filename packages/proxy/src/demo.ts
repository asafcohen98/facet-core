// The demo company's stack, wired for the live harness: mock IdP/policy engine, OpenFeature flags (flagd
// file source in the running demo, an in-memory OpenFeature provider in tests), the billing backend, and
// the controls the harness uses to switch roles and flags, reset, and tamper with the log.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createMockAuth, DEMO_FLAGS, DEMO_PERMISSIONS, DEMO_TENANTS, DEMO_USERS, flagdDocument, type BackendAdapter, type FlagsAdapter, type MockAuth } from '@facet/adapters';
import { createEngine, createMemoryStore, generatePem, loadSigningKeys, type AuditEntry, type Engine, type MemoryStore } from '@facet/engine';
import { loadManifest, ManifestError, type Manifest, type ManifestChange } from '@facet/manifest';

export interface DemoState {
  readonly tenants: readonly { id: string; name: string; flags: Readonly<Record<string, boolean>> }[];
  readonly users: readonly { id: string; name: string; tenantId: string; roles: readonly string[] }[];
  readonly roles: readonly string[];
}

export type ManifestApplyResult =
  | { readonly ok: true; readonly hash: string; readonly changes: readonly ManifestChange[] }
  | { readonly ok: false; readonly problems: readonly string[] };

export interface Demo {
  /** The backend's OpenAPI description (the console's contract check), when one is configured. */
  readonly openapiText?: string;
  /** The manifest in force, as text. */
  manifestText(): string;
  /** Validates and applies a new manifest (the console's manifest editor). Invalid text changes nothing. */
  applyManifest(text: string): Promise<ManifestApplyResult>;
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
  readonly backend: BackendAdapter & { reset?: () => void | Promise<void> };
  /** Builds the FlagsAdapter; `write` updates the company's flag source (flagd file, or memory). */
  readonly flags: { adapter: FlagsAdapter; write: (state: Readonly<Record<string, Readonly<Record<string, boolean>>>>) => Promise<void> };
}

export async function createDemoStack(o: DemoStackOptions): Promise<{ engine: Engine; demo: Demo }> {
  const original = loadManifest(o.manifestText);
  let current: { text: string; manifest: Manifest } = { text: o.manifestText, manifest: original };
  const auth: MockAuth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });
  const flagState: Record<string, Record<string, boolean>> = structuredClone(DEMO_FLAGS) as Record<string, Record<string, boolean>>;
  await o.flags.write(flagState);
  const { privatePem, publicPem } = generatePem();
  const store: MemoryStore = createMemoryStore();
  const engine = createEngine({ manifest: original, auth, flags: o.flags.adapter, backend: o.backend, keys: await loadSigningKeys(privatePem, publicPem), store });

  // The harness stands in for an admin signed in to Cordon; a real deployment puts this behind its own auth.
  const ADMIN = { userId: 'admin@console', roles: ['manifest_admin'] };
  const tenantIds = DEMO_TENANTS.map((t) => t.id);

  const demo: Demo = {
    ...(o.openapiText === undefined ? {} : { openapiText: o.openapiText }),
    manifestText: () => current.text,
    async applyManifest(text) {
      let next: Manifest;
      try {
        next = loadManifest(text);
      } catch (e) {
        if (e instanceof ManifestError) return { ok: false, problems: e.message.split('\n') };
        throw e;
      }
      const r = await engine.updateManifest(next, { text, actor: ADMIN, surface: 'console', tenants: tenantIds });
      current = { text, manifest: next };
      return { ok: true, ...r };
    },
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
        await engine.updateManifest(original, { text: o.manifestText, actor: ADMIN, surface: 'console', tenants: [] });
        current = { text: o.manifestText, manifest: original };
      }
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
