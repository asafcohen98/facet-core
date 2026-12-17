// Loads the upstreams this gateway serves: stored spec → catalog, policy file → validated policy.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseManifest, type Manifest } from '@facet/runtime';
import { parseSpec } from '@facet/spec-parser';
import { UpstreamCatalog } from './core/catalog';
import { loadPolicy } from './core/policy';
import type { UpstreamBinding } from './server';
import { upstreams as registry, type UpstreamConfig } from './upstream/registry';

/** Approved manifests for an upstream: config/manifests/<id>/*.json (drafts/ is never read). */
export function loadManifests(root: string, id: string): Manifest[] {
  const dir = join(root, 'config', 'manifests', id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => parseManifest(JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown, `config/manifests/${id}/${f}`));
}

/** Reads spec and policy for each id from the repository root. Throws on any invalid policy. */
export function loadUpstreams(root: string, ids: readonly string[], env: NodeJS.ProcessEnv = process.env): Record<string, UpstreamBinding> {
  const out: Record<string, UpstreamBinding> = {};
  for (const id of ids) {
    if (!Object.hasOwn(registry, id)) throw new Error(`unknown upstream ${id}`);
    const config = registry[id as keyof typeof registry] as UpstreamConfig;
    const catalog = new UpstreamCatalog(id, parseSpec(JSON.parse(readFileSync(join(root, config.spec), 'utf8'))));
    const policy = loadPolicy(readFileSync(join(root, 'config', 'policies', `${id}.yaml`), 'utf8'), catalog, loadManifests(root, id));
    out[id] = { config, catalog, policy, baseUrl: env[config.baseUrlEnv] ?? config.defaultBaseUrl };
  }
  return out;
}
