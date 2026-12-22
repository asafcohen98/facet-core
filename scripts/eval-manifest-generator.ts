// Runs the manifest generator over real public API descriptions and prints a Markdown table: how many
// screens and actions it drafts, and whether each draft passes the contract check. The files come from
// APIs.guru's openapi-directory package (`npm pack openapi-directory`, then untar it); pass their paths:
//   pnpm tsx scripts/eval-manifest-generator.ts /tmp/dir/package/api/stripe.com.json ...
import { readFileSync } from 'node:fs';
import { generateManifest, loadManifest } from '../packages/manifest/src/index';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const rows: string[] = ['| API | Operations | Screens | Actions | Contract check | Time |', '| --- | ---: | ---: | ---: | --- | ---: |'];
for (const file of process.argv.slice(2)) {
  const name = file.split('/api/').pop() ?? file;
  try {
    const spec = JSON.parse(readFileSync(file, 'utf8')) as { paths?: Record<string, Record<string, unknown>> };
    const ops = Object.values(spec.paths ?? {}).reduce((n, p) => n + Object.keys(p).filter((m) => METHODS.includes(m)).length, 0);
    const t = performance.now();
    const draft = generateManifest(spec);
    const ms = Math.round(performance.now() - t);
    const widgets = Object.values(loadManifest(draft.yaml).widgets);
    const actions = widgets.reduce((n, w) => n + Object.keys(w.actions).length, 0);
    const errors = draft.check.filter((c) => c.level === 'error').length;
    rows.push(`| ${name} | ${String(ops)} | ${String(widgets.length)} | ${String(actions)} | ${errors === 0 ? 'passes' : `${String(errors)} errors`} | ${String(ms)} ms |`);
  } catch (e) {
    rows.push(`| ${name} | | | | fails: ${(e instanceof Error ? e.message : String(e)).split('\n')[0] ?? ''} | |`);
  }
}
process.stdout.write(`${rows.join('\n')}\n`);
