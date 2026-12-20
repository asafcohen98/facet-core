// Reads what the MCP server serves: approved manifests and the parsed spec per upstream (the same files
// the gateway reads), the generated element presets (pin and vendor component), and the built element
// app. Throws on any invalid file, so a bad manifest stops the server instead of half-serving it.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { upstreams as registry, type UpstreamConfig } from '@facet/gateway/upstream';
import { parseManifest, type Manifest } from '@facet/runtime';
import { parseSpec, type Resource } from '@facet/spec-parser';
import { PRESETS } from '@facet/wrappers/generated/halvard/elements';
import { buildCatalog, type Catalog, type ElementTool } from './catalog';

export function loadManifests(configDir: string, id: string): Manifest[] {
  const dir = join(configDir, 'manifests', id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => parseManifest(JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown, `manifests/${id}/${f}`));
}

/** Element → the first generated preset with a vendor component (e.g. halvard.hosts → HostsTable). */
export function presetsByElement(): Record<string, { pin?: string; component?: string }> {
  const out: Record<string, { pin?: string; component?: string }> = {};
  for (const p of Object.values(PRESETS) as ReadonlyArray<{ element: string; pin?: string; component?: string }>) {
    const seen = out[p.element];
    if (seen !== undefined && seen.component !== undefined) continue;
    out[p.element] = { ...(p.pin === undefined ? {} : { pin: p.pin }), ...(p.component === undefined ? {} : { component: p.component }) };
  }
  return out;
}

export function loadCatalog(root: string, ids: readonly string[], configDir = join(root, 'config')): Catalog {
  const manifests: Manifest[] = [];
  const resources: Resource[] = [];
  for (const id of ids) {
    if (!Object.hasOwn(registry, id)) throw new Error(`unknown upstream ${id}`);
    const config = registry[id as keyof typeof registry] as UpstreamConfig;
    manifests.push(...loadManifests(configDir, id));
    resources.push(...parseSpec(JSON.parse(readFileSync(join(root, config.spec), 'utf8'))).resources);
  }
  return buildCatalog({ manifests, resources, presets: presetsByElement() });
}

export const CONFIG_SLOT = '<!--facet-element-config-->';

/** The app's per-element configuration: our own constants, embedded as inert JSON. */
export function elementConfig(tool: ElementTool): string {
  const json = JSON.stringify({
    element: tool.element,
    title: tool.title,
    ...(tool.pin === undefined ? {} : { pin: tool.pin }),
    ...(tool.component === undefined ? {} : { component: tool.component }),
    filters: tool.filters.map((f) => f.name),
  }).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `<script type="application/json" id="facet-element-config">${json}</script>`;
}

/** Fills the built app's config slot for one element. */
export function appHtmlFor(template: string): (tool: ElementTool) => string {
  if (!template.includes(CONFIG_SLOT)) throw new Error('the element app has no config slot; rebuild it');
  return (tool) => template.replace(CONFIG_SLOT, () => elementConfig(tool));
}

export const APP_FILE = new URL('../dist/app.html', import.meta.url);

export function readAppTemplate(file: URL = APP_FILE): string {
  if (!existsSync(file)) throw new Error(`element app not built: run \`pnpm --filter @facet/mcp-server build:app\` (${file.pathname})`);
  return readFileSync(file, 'utf8');
}
