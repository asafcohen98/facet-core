// The mapper evaluation harness. Prints precision and recall per stage and per split, and fails
// (exit 1) when stage 1 alone, used as-is with zero manual edits, gets fewer than 80% of the labelled
// bindings right. Stage 2 runs only with model credentials (FACET_EVAL_MODEL=1); CI has none, so it reports
// stage 1 and its ablations.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  anthropicSuggester,
  mapHeuristic,
  refineWithModel,
  score,
  total,
  type ComponentMapping,
  type HeuristicOptions,
  type LabelledCase,
  type Score,
} from '../src/index';
import { hasModelCredentials, loadContracts, loadSpec, pick } from './shared';

const BAR = 0.8;
const labels = JSON.parse(readFileSync(resolve(import.meta.dirname, '../eval/labels.json'), 'utf8')) as { cases: LabelledCase[] };
const contracts = loadContracts('config/components/halvard/contracts.json');
const verbose = process.argv.includes('--verbose');

type Run = { name: string; map: (c: LabelledCase) => Promise<ComponentMapping> };

function heuristic(opts: HeuristicOptions): Run['map'] {
  return async (c) => {
    const { r, c: k } = pick(loadSpec(c.spec), contracts, c.resource, c.component);
    return mapHeuristic(r, k, opts);
  };
}

const runs: Run[] = [
  { name: 'stage 1, names only', map: heuristic({ synonyms: false, descriptions: false }) },
  { name: 'stage 1, names + descriptions', map: heuristic({ synonyms: false }) },
  { name: 'stage 1 (full heuristics)', map: heuristic({}) },
];
const live = process.env.FACET_EVAL_MODEL === '1';
if (live && hasModelCredentials()) {
  const suggest = anthropicSuggester();
  runs.push({
    name: `stage 1 + 2 (${process.env.FACET_MODEL ?? 'claude-sonnet-5-5'})`,
    map: async (c) => {
      const { r, c: k } = pick(loadSpec(c.spec), contracts, c.resource, c.component);
      return (await refineWithModel(r, k, mapHeuristic(r, k), suggest)).mapping;
    },
  });
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`.padStart(6);
let failed = false;
console.log(`Mapper evaluation: ${labels.cases.length} labelled resource→component pairs (${labels.cases.filter((c) => c.split === 'held-out').length} held out)\n`);
console.log(`${'run'.padEnd(34)} ${'split'.padEnd(9)} correct/expected  precision  recall  to review`);
for (const run of runs) {
  const per = new Map<string, Score[]>();
  for (const c of labels.cases) {
    const s = score(await run.map(c), c);
    for (const split of ['all', c.split]) per.set(split, [...(per.get(split) ?? []), s]);
    if (verbose && run === runs.at(-1)) for (const e of s.errors) console.log(`    ${c.id}: ${e}`);
  }
  for (const split of ['all', 'tune', 'held-out']) {
    const t = total(per.get(split) ?? []);
    console.log(
      `${run.name.padEnd(34)} ${split.padEnd(9)} ${`${t.correct}/${t.expected}`.padStart(15)}  ${pct(t.precision).padStart(9)}  ${pct(t.recall)}  ${String(t.needsReview).padStart(9)}`,
    );
    if (run.name === 'stage 1 (full heuristics)' && split === 'all' && (t.recall < BAR || t.precision < BAR)) failed = true;
  }
}
if (!(live && hasModelCredentials())) console.log('\nstage 2 (model): not run — set FACET_EVAL_MODEL=1 with model credentials (`ant auth login` or ANTHROPIC_API_KEY).');
console.log(`\nBar: stage 1 precision and recall ≥ ${BAR * 100}% with zero manual edits → ${failed ? 'FAIL' : 'PASS'}`);
if (failed) process.exit(1);
