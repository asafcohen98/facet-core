// pnpm widget:extract --app apps/watchpost --widget src/AlertsTable.tsx#AlertsTable \
//   --route /teams/northwind/alerts --pattern /teams/:teamId/alerts --api https://api.watchpost.example \
//   --out apps/watchpost/dist/cordon/alerts.html \
//   [--check --openapi apps/watchpost/openapi.yaml --manifest apps/watchpost/cordon/manifest.yaml \
//    --samples apps/watchpost/cordon/samples.json --report <dir> \
//    [--publish https://cordon.example.com --source "CI main@abc1234"]]
//
// With --check it then opens the page as an agent would and reports what works and what does not. It exits
// with 1 when something will not work inside an agent. With --publish it also sends the report to that
// Cordon, for the console's Widgets page, with the token in CORDON_ADMIN_TOKEN.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { apiMap } from './apimap';
import { extractWidget } from './build';
import { inspectWidget, reportMarkdown, type Samples } from './inspect';
import { publishReport } from './publish';

const { values } = parseArgs({
  options: {
    app: { type: 'string' },
    main: { type: 'string', default: 'src/main.tsx' },
    widget: { type: 'string' },
    route: { type: 'string' },
    pattern: { type: 'string' },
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
const [file, exportName] = (values.widget ?? '').split('#');
if (values.app === undefined || file === undefined || file === '' || exportName === undefined || values.route === undefined || values.out === undefined) {
  process.stderr.write('usage: widget:extract --app <dir> [--main src/main.tsx] --widget <file>#<Export> --route <path> [--pattern <route pattern>] --api <origin>... [--relative] --out <page.html> [--check [--openapi <file>] [--manifest <file>] [--samples <file>] [--report <dir>] [--publish <cordon url> [--source <text>]]]\n');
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
  main: values.main,
  widget: { file: resolve(values.app, file), exportName, route: values.route, pattern: values.pattern },
  apiOrigins: values.api.map((o) => new URL(o).origin),
  relative: values.relative,
  title: values.title,
  out: values.out,
});
process.stdout.write(`${values.out}: ${(res.bytes / 1024).toFixed(0)} KiB, router ${res.router}\n`);

if (values.check) {
  const read = (f: string | undefined) => (f === undefined ? undefined : readFileSync(resolve(f), 'utf8'));
  const openapi = read(values.openapi);
  const report = await inspectWidget({
    widget: values.title ?? exportName,
    html: res.html,
    bytes: res.bytes,
    router: res.router,
    map: openapi === undefined ? undefined : apiMap(openapi, read(values.manifest)),
    samples: values.samples === undefined ? undefined : (JSON.parse(read(values.samples) ?? '{}') as Samples),
    out: resolve(values.report ?? values.out.replace(/\.html?$/i, '') + '-report'),
  });
  process.stdout.write(`\n${reportMarkdown(report)}`);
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
