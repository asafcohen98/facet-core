// pnpm manifest:generate <api description> [--out manifest.yaml] [--only invoices,refunds]: a first manifest from the company's
// own API description: an OpenAPI 3 or Swagger 2.0 file, a GraphQL schema, or the URL of any of them
// (such as http://localhost:8000/openapi.json from a running FastAPI service). Writes the draft, then lists what a person must decide and what it left out, and runs
// the contract check on the draft. Exits 1 if the draft fails the check.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadApiDescription } from './api-description';
import { generateManifest } from './generate';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string', short: 'o' }, only: { type: 'string' } } });
const input = positionals[0];
if (input === undefined) {
  process.stderr.write('usage: manifest:generate <openapi.yaml|json|schema.graphql|URL> [--out manifest.yaml] [--only invoices,refunds]\n');
  process.exit(2);
}
const started = performance.now();
const text = /^https?:\/\//i.test(input) ? await (async () => {
  const res = await fetch(input, { headers: { accept: 'application/json, application/yaml;q=0.9, text/plain;q=0.5' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${input} answered ${String(res.status)}`);
  return res.text();
})() : readFileSync(input, 'utf8');
const description = loadApiDescription(text);
const draft = generateManifest(description.doc, values.only === undefined ? {} : { only: values.only.split(',') });
if (values.out === undefined) process.stdout.write(draft.yaml);
else writeFileSync(values.out, draft.yaml);
const say = (s: string) => process.stderr.write(`${s}\n`);
say('');
say(`Drafted ${values.out ?? 'a manifest'} from ${input} (${{ openapi: 'OpenAPI 3', swagger2: 'Swagger 2.0', graphql: 'GraphQL' }[description.kind]}) in ${String(Math.round(performance.now() - started))} ms.`);
say(draft.check.length === 0 ? 'Contract check: the draft matches the API.' : `Contract check: ${String(draft.check.length)} problem(s):`);
for (const f of draft.check) say(`  ${f.path}: ${f.message}`);
if (draft.review.length > 0) {
  say('');
  say(`Decide before going live (${String(draft.review.length)}):`);
  for (const r of draft.review) say(`  - ${r.path}: ${r.message}`);
}
if (draft.skipped.length > 0) {
  say('');
  say(`Left out (${String(draft.skipped.length)}):`);
  for (const s of draft.skipped) say(`  - ${s.path} ${s.message}`);
}
process.exitCode = draft.check.some((f) => f.level === 'error') ? 1 : 0;
