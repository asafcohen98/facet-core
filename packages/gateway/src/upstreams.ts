// Loads the upstreams this gateway serves: stored spec → catalog, policy file → validated policy,
// approved manifests, and the published mappings (current and archived versions, M4b).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ArchivedMappingSchema, parseManifest, parseMapping, type ArchivedMapping, type Manifest, type MappingFile } from '@facet/runtime';
import { parseSpec } from '@facet/spec-parser';
import { UpstreamCatalog } from './core/catalog';
import { loadPolicy } from './core/policy';
import type { UpstreamBinding } from './server';
import { upstreams as registry, type UpstreamConfig } from './upstream/registry';

export interface ConfigDirs {
  /** Manifests, policies and mappings. */
  readonly config: string;
  /** Root of the registry's spec paths. */
  readonly specs: string;
}

/** Approved manifests for an upstream: <config>/manifests/<id>/*.json (drafts/ is never read). */
export function loadManifests(root: string, id: string, configDir = join(root, 'config')): Manifest[] {
  const dir = join(configDir, 'manifests', id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => parseManifest(JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown, `manifests/${id}/${f}`));
}

export interface PublishedMappings {
  readonly current: MappingFile | undefined;
  /** By `<element>@<version>`. */
  readonly archive: ReadonlyMap<string, ArchivedMapping>;
}

/** Published mappings: <config>/mappings/<id>/mapping.json and archive/<element>@<version>.json. */
export function loadMappings(configDir: string, id: string): PublishedMappings {
  const dir = join(configDir, 'mappings', id);
  const file = join(dir, 'mapping.json');
  const current = existsSync(file) ? parseMapping(JSON.parse(readFileSync(file, 'utf8')) as unknown) : undefined;
  const archive = new Map<string, ArchivedMapping>();
  const adir = join(dir, 'archive');
  if (existsSync(adir)) {
    for (const f of readdirSync(adir).filter((x) => x.endsWith('.json')).sort()) {
      const a = ArchivedMappingSchema.parse(JSON.parse(readFileSync(join(adir, f), 'utf8')) as unknown);
      archive.set(`${a.element}@${a.elementVersion}`, a);
    }
  }
  return { current, archive };
}

/** Reads spec, policy, manifests and mappings for each id. Throws on any invalid file. */
export function loadUpstreams(root: string, ids: readonly string[], env: NodeJS.ProcessEnv = process.env, dirs: ConfigDirs = { config: join(root, 'config'), specs: root }): Record<string, UpstreamBinding> {
  const out: Record<string, UpstreamBinding> = {};
  for (const id of ids) {
    if (!Object.hasOwn(registry, id)) throw new Error(`unknown upstream ${id}`);
    const config = registry[id as keyof typeof registry] as UpstreamConfig;
    const catalog = new UpstreamCatalog(id, parseSpec(JSON.parse(readFileSync(join(dirs.specs, config.spec), 'utf8'))));
    const policy = loadPolicy(readFileSync(join(dirs.config, 'policies', `${id}.yaml`), 'utf8'), catalog, loadManifests(root, id, dirs.config));
    out[id] = { config, catalog, policy, mappings: loadMappings(dirs.config, id), baseUrl: env[config.baseUrlEnv] ?? config.defaultBaseUrl };
  }
  return out;
}
