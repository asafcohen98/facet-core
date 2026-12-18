// Usage: pnpm mapping:generate <spec.json> <contracts.json> <out.json> <resource:Component>... [--model]
// Stage 1 always; stage 2 (model, schema only) with --model and credentials. Writes mapping.json.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { anthropicSuggester, mapHeuristic, refineWithModel, type ComponentMapping, type MappingFile } from '../src/index';
import { ROOT, hasModelCredentials, loadContracts, loadSpec, pick } from './shared';

const args = process.argv.slice(2);
const useModel = args.includes('--model');
const [specPath, contractsPath, out, ...pairs] = args.filter((a) => a !== '--model');
if (!specPath || !contractsPath || !out || pairs.length === 0) {
  console.error('usage: mapping:generate <spec.json> <contracts.json> <out.json> <resource:Component>... [--model]');
  process.exit(2);
}
if (useModel && !hasModelCredentials()) {
  console.error('--model needs credentials: run `ant auth login` or set ANTHROPIC_API_KEY');
  process.exit(2);
}
const spec = loadSpec(specPath);
const contracts = loadContracts(contractsPath);
const suggest = useModel ? anthropicSuggester() : undefined;

const mappings: ComponentMapping[] = [];
for (const pair of pairs) {
  const [resource, component] = pair.split(':');
  if (!resource || !component) throw new Error(`bad pair ${pair}`);
  const { r, c } = pick(spec, contracts, resource, component);
  let m = mapHeuristic(r, c);
  if (suggest) {
    const res = await refineWithModel(r, c, m, suggest);
    m = res.mapping;
    for (const why of res.rejected) console.warn(`  ${pair}: model suggestion rejected: ${why}`);
  }
  mappings.push(m);
  const required = m.unbound.targets.filter((t) => t.required).map((t) => t.target);
  console.log(`${pair}: ${m.bindings.length} bindings, ${m.events.length} events, ${m.review.length} to review${required.length ? `, required unbound: ${required.join(', ')}` : ''}`);
}
const file: MappingFile = {
  version: 1,
  spec: { title: spec.title, version: spec.version },
  library: { name: contracts.library, version: contracts.libraryVersion },
  mappings,
};
writeFileSync(resolve(ROOT, out), JSON.stringify(file, null, 2) + '\n');
console.log(`→ ${out}`);
