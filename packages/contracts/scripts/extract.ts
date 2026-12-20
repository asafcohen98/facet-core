// Usage: pnpm contracts:extract <library-dir> <out.json> [--argtypes <argtypes.json>] [--entry <file>] [--version <v>]
// Reads the library's package.json and src/index.ts (or --entry, relative to the library), writes contracts.json.
// --version overrides package.json's version (for a release entry point such as src/next/index.ts).
// argtypes.json (optional): { "<Component>": { "<prop>": { "description"?, "options"? } } }, e.g. exported from Storybook.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractContracts, mergeArgTypes, type ArgTypes } from '../src/index';

const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const argPath = opt('--argtypes');
const entry = opt('--entry') ?? 'src/index.ts';
const version = opt('--version');
const [dir, out] = argv;
if (!dir || !out) {
  console.error('usage: contracts:extract <library-dir> <out.json> [--argtypes <file>]');
  process.exit(2);
}
const root = resolve(dir);
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { name: string; version: string };
let contracts = extractContracts({ entry: resolve(root, entry), library: pkg.name, libraryVersion: version ?? pkg.version });
if (argPath) {
  const all = JSON.parse(readFileSync(resolve(argPath), 'utf8')) as Record<string, ArgTypes>;
  contracts = { ...contracts, components: contracts.components.map((c) => {
    const a = all[c.name];
    return a ? mergeArgTypes(c, a) : c;
  }) };
}
writeFileSync(resolve(out), JSON.stringify(contracts, null, 2) + '\n');
console.log(`${contracts.components.length} component contracts → ${out}`);
for (const c of contracts.components) console.log(`  ${c.name}: ${c.props.length} props, ${c.events.length} events`);
