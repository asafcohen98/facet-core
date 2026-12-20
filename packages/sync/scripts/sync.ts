// Usage: pnpm sync <upstream> --spec <new-spec.json> --contracts <new-contracts.json> [--config <dir>] [--spec-root <dir>] [--date <yyyy-mm-dd>]
// Diffs the served spec (<spec-root>/specs/<upstream>.json) and contracts (<config>/components/<upstream>/contracts.json)
// against the new ones, then writes: manifests (new versions), mapping.json, archived mappings of the previous
// versions, the new spec and contracts snapshots, and open review items (<config>/sync/<upstream>/reviews.json).
// Every manifest is validated before anything is written; on any error nothing changes.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContractsFile } from '@facet/contracts';
import type { MappingFile } from '@facet/mapper';
import { parseManifest, parseMapping, type ManifestInput } from '@facet/runtime';
import { parseSpec } from '@facet/spec-parser';
import { syncUpstream, type ReviewItem } from '../src/index';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const specPath = opt('--spec');
const contractsPath = opt('--contracts');
const config = resolve(opt('--config') ?? join(ROOT, 'config'));
const specRoot = resolve(opt('--spec-root') ?? ROOT);
const date = opt('--date') ?? new Date().toISOString().slice(0, 10);
const [upstream] = argv;
if (!upstream || !/^[a-z][a-z0-9-]*$/.test(upstream) || !specPath || !contractsPath) {
  console.error('usage: sync <upstream> --spec <new-spec.json> --contracts <new-contracts.json> [--config <dir>] [--spec-root <dir>] [--date <d>]');
  process.exit(2);
}

const read = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8')) as unknown;
const write = (p: string, v: unknown) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
};

const servedSpecPath = join(specRoot, 'specs', `${upstream}.json`);
const contractsFile = join(config, 'components', upstream, 'contracts.json');
const mappingPath = join(config, 'mappings', upstream, 'mapping.json');
const manifestDir = join(config, 'manifests', upstream);
const reviewsPath = join(config, 'sync', upstream, 'reviews.json');

const newSpecRaw = read(resolve(specPath));
const manifestFiles = readdirSync(manifestDir).filter((f) => f.endsWith('.json')).sort();
const manifests = manifestFiles.map((f) => read(join(manifestDir, f)) as ManifestInput);
const mapping = parseMapping(read(mappingPath)) as MappingFile;

const result = syncUpstream({
  specBefore: parseSpec(read(servedSpecPath)),
  specAfter: parseSpec(newSpecRaw),
  contractsBefore: read(contractsFile) as ContractsFile,
  contractsAfter: read(resolve(contractsPath)) as ContractsFile,
  mapping,
  manifests,
  date,
});

// Validate everything first.
result.elements.forEach((e, i) => parseManifest(e.manifest, `${manifestFiles[i]} (after sync)`));
parseMapping(result.mapping);

for (const c of result.changes) console.log(`  change  ${JSON.stringify(c)}`);
if (result.status === 'unchanged') {
  console.log('no contract changes');
  process.exit(0);
}

result.elements.forEach((e, i) => {
  if (e.to === e.from) return;
  write(join(config, 'mappings', upstream, 'archive', `${e.element}@${e.from}.json`), {
    version: 1, element: e.element, elementVersion: e.from, spec: mapping.spec, library: mapping.library, mappings: e.previous,
  });
  write(join(manifestDir, manifestFiles[i] as string), e.manifest);
  console.log(`  element ${e.element} ${e.from} → ${e.to}${e.renames.length ? ` (renames: ${e.renames.map((r) => `${r.from}→${r.to}`).join(', ')})` : ''}`);
});
write(mappingPath, result.mapping);
write(contractsFile, read(resolve(contractsPath)));
write(servedSpecPath, newSpecRaw);

type ReviewFile = { version: 1; items: (ReviewItem & { opened: string; proposal?: unknown })[] };
const existing: ReviewFile = existsSync(reviewsPath) ? (read(reviewsPath) as ReviewFile) : { version: 1, items: [] };
const proposals = new Map(result.pairs.filter((p) => p.status === 'review').map((p) => [p.pair, p.mapping]));
const items = [
  ...existing.items,
  ...result.reviews.map((r) => ({ ...r, opened: date, ...(r.kind === 'mapping' && proposals.has(r.pair) ? { proposal: proposals.get(r.pair) } : {}) })),
];
write(reviewsPath, { version: 1, items } satisfies ReviewFile);
for (const r of result.reviews) console.log(`  review  [${r.kind}] ${r.pair}: ${r.reason}`);
console.log(`sync ${upstream}: ${result.status}`);
