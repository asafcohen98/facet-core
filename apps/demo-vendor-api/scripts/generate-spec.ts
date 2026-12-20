/** Writes specs/halvard.json (and the scripted next release, specs/releases/halvard-next.json) from the route table.
 * Run: pnpm --filter @facet-app/demo-vendor-api spec:generate */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOpenApi } from '../src/openapi';

const out = {
  current: fileURLToPath(new URL('../../../specs/halvard.json', import.meta.url)),
  next: fileURLToPath(new URL('../../../specs/releases/halvard-next.json', import.meta.url)),
} as const;

for (const [release, path] of Object.entries(out) as [keyof typeof out, string][]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(buildOpenApi(release), null, 2) + '\n');
  console.log(`wrote ${path}`);
}
