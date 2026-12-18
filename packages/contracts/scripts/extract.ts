// Usage: pnpm contracts:extract <library-dir> <out.json> [--argtypes <argtypes.json>]
// Reads the library's package.json and src/index.ts, writes contracts.json.
// argtypes.json (optional): { "<Component>": { "<prop>": { "description"?, "options"? } } }, e.g. exported from Storybook.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractContracts, mergeArgTypes, type ArgTypes } from '../src/index';

const [dir, out, flag, argPath] = process.argv.slice(2);
if (!dir || !out) {
  console.error('usage: contracts:extract <library-dir> <out.json> [--argtypes <file>]');
  process.exit(2);
}
const root = resolve(dir);
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { name: string; version: string };
let contracts = extractContracts({ entry: resolve(root, 'src/index.ts'), library: pkg.name, libraryVersion: pkg.version });
if (flag === '--argtypes' && argPath) {
  const all = JSON.parse(readFileSync(resolve(argPath), 'utf8')) as Record<string, ArgTypes>;
  contracts = { ...contracts, components: contracts.components.map((c) => {
    const a = all[c.name];
    return a ? mergeArgTypes(c, a) : c;
  }) };
}
writeFileSync(resolve(out), JSON.stringify(contracts, null, 2) + '\n');
console.log(`${contracts.components.length} component contracts → ${out}`);
for (const c of contracts.components) console.log(`  ${c.name}: ${c.props.length} props, ${c.events.length} events`);
