// pnpm wrappers:generate [--check]: writes packages/wrappers/generated/<upstream>/ from config/.
// --check fails when the generated files are out of date (CI).
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generate, type GenerateInput } from '../src/generate';

const root = resolve(import.meta.dirname, '../../..');
const configDir = process.env.FACET_CONFIG_DIR ?? join(root, 'config');
const check = process.argv.includes('--check');
const json = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8'));

// Which vendor library releases each generated package carries, and its CSS (vendor-specific, not in the mapping).
const VENDORS: Record<string, Omit<GenerateInput, 'manifests' | 'mapping' | 'upstream'>> = {
  halvard: {
    globalName: 'FacetHalvard',
    tokens: 'halvard',
    libraries: { name: '@facet-app/demo-vendor-ui', css: '@facet-app/demo-vendor-ui/styles.css', releases: { '0.0.0': '@facet-app/demo-vendor-ui', '1.1.0': '@facet-app/demo-vendor-ui/next' } },
    builtins: [{ name: 'Approvals', element: 'facet.approvals', title: 'Approvals' }],
  },
};

let stale = 0;
for (const [upstream, vendor] of Object.entries(VENDORS)) {
  const mdir = join(configDir, 'manifests', upstream);
  const manifests = readdirSync(mdir).filter((f) => f.endsWith('.json')).sort().map((f) => json(join(mdir, f)) as GenerateInput['manifests'][number]);
  const mapping = json(join(configDir, 'mappings', upstream, 'mapping.json')) as GenerateInput['mapping'];
  const files = generate({ upstream, manifests, mapping, ...vendor });
  const out = join(import.meta.dirname, '../generated', upstream);
  mkdirSync(out, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const path = join(out, name);
    const current = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    if (current === content) continue;
    if (check) {
      stale += 1;
      console.error(`out of date: ${path}`);
    } else {
      writeFileSync(path, content);
      console.log(`wrote ${path}`);
    }
  }
}
if (stale > 0) {
  console.error('Run `pnpm wrappers:generate` and commit the result.');
  process.exit(1);
}
