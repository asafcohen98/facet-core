// pnpm widget:extract --app apps/watchpost --main src/main.tsx --widget src/AlertsTable.tsx#AlertsTable \
//   --route /teams/northwind/alerts --pattern /teams/:teamId/alerts --api https://api.watchpost.example \
//   --out apps/watchpost/dist/cordon/alerts.html
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { extractWidget } from './build';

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
  },
});
const [file, exportName] = (values.widget ?? '').split('#');
if (values.app === undefined || file === undefined || file === '' || exportName === undefined || values.route === undefined || values.out === undefined) {
  process.stderr.write('usage: widget:extract --app <dir> [--main src/main.tsx] --widget <file>#<Export> --route <path> [--pattern <route pattern>] --api <origin>... [--relative] --out <page.html>\n');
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
