// pnpm widget:extract --app apps/watchpost --widget src/AlertsTable.tsx#AlertsTable \
//   (or a Vue app: --app apps/watchpost-vue --widget src/AlertsTable.vue, the default export) \
//   --route /teams/northwind/alerts --pattern /teams/:teamId/alerts --api https://api.watchpost.example \
//   --out apps/watchpost/dist/cordon/alerts.html [--outlet Routes, for a React Router 5 app] \
//   [--check --openapi apps/watchpost/openapi.yaml --manifest apps/watchpost/cordon/manifest.yaml \
//    --samples apps/watchpost/cordon/samples.json --report <dir> \
//    [--publish https://cordon.example.com --source "CI main@abc1234"]]
//
// With --check it then opens the page as an agent would and reports what works and what does not. It exits
// with 1 when something will not work inside an agent. With --publish it also sends the report to that
// Cordon, for the console's Widgets page, with the token in CORDON_ADMIN_TOKEN.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { apiMap } from './apimap';
import { extractWidget } from './build';
import { inspectWidget, reportMarkdown, type Samples } from './inspect';
import { publishReport } from './publish';

const { values } = parseArgs({
  options: {
    app: { type: 'string' },
    main: { type: 'string' },
    widget: { type: 'string' },
    route: { type: 'string' },
    pattern: { type: 'string' },
    outlet: { type: 'string' },
    api: { type: 'string', multiple: true, default: [] },
    relative: { type: 'boolean', default: false },
    title: { type: 'string' },
    out: { type: 'string' },
    check: { type: 'boolean', default: false },
    openapi: { type: 'string' },
    manifest: { type: 'string' },
    samples: { type: 'string' },
    report: { type: 'string' },
    publish: { type: 'string' },
    source: { type: 'string' },
  },
});
const [file, named] = (values.widget ?? '').split('#');
// A file with no #Export means its default export, as with a Vue single-file component.
const exportName = named === undefined || named === '' ? 'default' : named;
// The file that mounts the app: the usual names in React and Vue apps, unless --main says.
const MAINS = ['src/main.tsx', 'src/main.ts', 'src/main.jsx', 'src/main.js', 'src/index.tsx', 'src/index.ts', 'src/index.jsx', 'src/index.js'];
const main = values.main ?? (values.app === undefined ? undefined : MAINS.find((m) => existsSync(resolve(values.app ?? '.', m))));
if (main === undefined && values.app !== undefined) {
  process.stderr.write(`Found none of ${MAINS.join(', ')} in ${values.app}. Point --main at the file that mounts the app.\n`);
  process.exit(2);
}
if (values.app === undefined || main === undefined || file === undefined || file === '' || values.route === undefined || values.out === undefined) {
  process.stderr.write('usage: widget:extract --app <dir> [--main src/main.tsx] --widget <file>[#<Export>] --route <path> [--pattern <route pattern>] --api <origin>... [--relative] --out <page.html> [--check [--openapi <file>] [--manifest <file>] [--samples <file>] [--report <dir>] [--publish <cordon url> [--source <text>]]]\n');
  process.exit(2);
}
if (values.publish !== undefined && !values.check) {
  process.stderr.write('--publish sends the check\'s report, so it needs --check.\n');
  process.exit(2);
}
const adminToken = process.env.CORDON_ADMIN_TOKEN;
if (values.publish !== undefined && (adminToken === undefined || adminToken === '')) {
  process.stderr.write('--publish needs CORDON_ADMIN_TOKEN: a token for someone allowed to ship widgets (cordon:manifest.propose).\n');
  process.exit(2);
}

const res = await extractWidget({
  app: values.app,
  main,
  widget: { file: resolve(values.app, file), exportName, route: values.route, pattern: values.pattern },
  apiOrigins: values.api.map((o) => new URL(o).origin),
  relative: values.relative,
  title: values.title,
  out: values.out,
  outlet: values.outlet,
});
const partsBytes = res.parts === undefined ? 0 : Object.values(res.parts).reduce((n, p) => n + Buffer.byteLength(p), 0);
process.stdout.write(`${values.out}: ${(res.bytes / 1024).toFixed(0)} KiB, ${res.framework}, router ${res.router}${res.parts === undefined ? '' : `, plus ${String(Object.keys(res.parts).length)} parts (${(partsBytes / 1024).toFixed(0)} KiB) Cordon serves as the page needs them`}\n`);

if (values.check) {
  const read = (f: string | undefined) => (f === undefined ? undefined : readFileSync(resolve(f), 'utf8'));
  const openapi = read(values.openapi);
  const report = await inspectWidget({
    widget: values.title ?? (exportName === 'default' ? file.replace(/^.*\//, '').replace(/\.\w+$/, '') : exportName),
    html: res.html,
    bytes: res.bytes,
    router: res.router,
    parts: res.parts,
    map: openapi === undefined ? undefined : apiMap(openapi, read(values.manifest)),
    samples: values.samples === undefined ? undefined : (JSON.parse(read(values.samples) ?? '{}') as Samples),
    out: resolve(values.report ?? values.out.replace(/\.html?$/i, '') + '-report'),
  });
  process.stdout.write(`\n${reportMarkdown(report)}`);
  if (values.openapi !== undefined && values.manifest !== undefined) {
    const dir = resolve(values.report ?? values.out.replace(/\.html?$/i, '') + '-report');
    process.stdout.write(`\nTo add what the page reads to your manifest: pnpm manifest:suggest ${values.openapi} --manifest ${values.manifest} --calls ${dir}/calls.json --out suggested.yaml\n`);
  }
  if (values.publish !== undefined && adminToken !== undefined) {
    const sent = await publishReport({ cordon: values.publish, token: adminToken, report, ...(values.source === undefined ? {} : { source: values.source }) });
    if (!sent.ok) {
      process.stderr.write(`Could not send the report to Cordon: ${sent.error}\n`);
      process.exit(3);
    }
    process.stdout.write(`\nSent to Cordon (${new URL(values.publish).host}) at ${sent.at}: it shows on the console's Widgets page.\n`);
  }
  process.exit(report.passed ? 0 : 1);
}
