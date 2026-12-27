// pnpm manifest:suggest <api description> --manifest manifest.yaml --calls calls.json [--out suggested.yaml]: adds to
// the manifest what a lifted page reads and the manifest does not map yet, from the calls the page made (the
// `calls.json` that `widget:extract --check` writes beside its report). Writes the suggested manifest, then lists
// what it added and what a person must still decide.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { suggestFromCalls, type RecordedCall } from './suggest';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { manifest: { type: 'string' }, calls: { type: 'string' }, out: { type: 'string', short: 'o' } } });
const api = positionals[0];
if (api === undefined || values.manifest === undefined || values.calls === undefined) {
  process.stderr.write('usage: manifest:suggest <openapi.yaml|schema.graphql|introspection.json> --manifest manifest.yaml --calls calls.json [--out suggested.yaml]\n');
  process.exit(2);
}
const calls = JSON.parse(readFileSync(values.calls, 'utf8')) as RecordedCall[];
const s = suggestFromCalls({ manifestText: readFileSync(values.manifest, 'utf8'), apiText: readFileSync(api, 'utf8'), calls });
if (values.out === undefined) process.stdout.write(s.yaml);
else writeFileSync(values.out, s.yaml);
const say = (t: string) => process.stderr.write(`${t}\n`);
say('');
say(s.added.length === 0 ? 'The manifest already maps everything the page reads.' : `Added what the page reads (${String(s.added.length)}):`);
for (const a of s.added) say(`  + ${a.path}: ${a.message}`);
if (s.review.length > 0) {
  say('');
  say(`Decide (${String(s.review.length)}):`);
  for (const r of s.review) say(`  - ${r.path}: ${r.message}`);
}
