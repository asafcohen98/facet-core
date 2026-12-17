/** Writes specs/halvard.json from the route table. Run: pnpm --filter @facet-app/demo-vendor-api spec:generate */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildOpenApi } from '../src/openapi';

export const SPEC_PATH = fileURLToPath(new URL('../../../specs/halvard.json', import.meta.url));

writeFileSync(SPEC_PATH, JSON.stringify(buildOpenApi(), null, 2) + '\n');
console.log(`wrote ${SPEC_PATH}`);
