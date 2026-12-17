// Writes draft element manifests for one upstream: `pnpm manifests:draft <upstream> <spec.json>`.
// Drafts go to config/manifests/<upstream>/drafts/; a person reviews them and saves the approved
// version as config/manifests/<upstream>/<resource>.json. Never overwrites an approved manifest.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSpec } from '@facet/spec-parser';
import { checkManifest, draftManifest } from '../src/index';

const [upstream, specPath, owner = 'unassigned'] = process.argv.slice(2);
if (upstream === undefined || specPath === undefined || !/^[a-z][a-z0-9-]{0,39}$/.test(upstream)) {
  console.error('usage: pnpm manifests:draft <upstream> <spec.json> [owner]');
  process.exit(2);
}
const model = parseSpec(JSON.parse(readFileSync(specPath, 'utf8')) as unknown);
const dir = join('config', 'manifests', upstream, 'drafts');
mkdirSync(dir, { recursive: true });
const date = new Date().toISOString().slice(0, 10);
for (const r of model.resources) {
  const m = draftManifest(r, { upstream, owner, date });
  const file = join(dir, `${r.id}.json`);
  writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`);
  const review = m.fields.length + m.actions.length;
  const drift = checkManifest(m, r);
  console.log(`${file}: ${String(m.fields.length)} fields, ${String(m.actions.length)} actions, ${String(review)} items need review${drift.unclassifiedFields.length > 0 ? ' (drift!)' : ''}`);
}
