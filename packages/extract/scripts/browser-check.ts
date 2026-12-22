// The browser half of the proof: `pnpm --filter @facet/extract browser-check [--out dir]`. It lifts
// Watchpost's alerts table with the extractor, opens it in a stand-in MCP host with the host's CSP (no
// network at all), and checks in Chromium that:
//   1. the widget renders inside Watchpost's own providers, at the team's route, with Cordon's data;
//   2. a field Cordon withheld is not on the page;
//   3. a click (React Query mutation) and the store (a filter) work;
//   4. every request went to Cordon through the MCP bridge, the app's start-up analytics were refused,
//      and nothing at all reached the network;
//   5. with Cordon's network layer left out, the host's CSP still refuses the app's own API calls.
// It writes report.md and screenshots, and exits with 1 if any check fails.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, type Frame, type Page } from '@playwright/test';
import { withHostCsp } from '@facet/mcp-apps';
import { build, type Rolldown } from 'vite';
import { extractWidget } from '../src/build';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const { values } = parseArgs({ options: { out: { type: 'string', default: 'widget-check' } } });
const out = resolve(values.out);
mkdirSync(out, { recursive: true });

const lift = (withoutNetworkLayer: boolean) =>
  extractWidget({
    app: here('../../../apps/watchpost'),
    main: 'src/main.tsx',
    widget: { file: here('../../../apps/watchpost/src/AlertsTable.tsx'), exportName: 'AlertsTable', route: '/teams/northwind/alerts', pattern: '/teams/:teamId/alerts' },
    apiOrigins: ['https://api.watchpost.example'],
    title: 'Watchpost alerts',
    withoutNetworkLayer,
  });
const lifted = await lift(false);
const bare = await lift(true);

const built = await build({
  configFile: false,
  logLevel: 'warn',
  root: here('../check'),
  build: { write: false, minify: false, target: 'es2022', modulePreload: false, rollupOptions: { input: here('../check/host.ts'), output: { format: 'es', codeSplitting: false, entryFileNames: 'host.js' } } },
});
let hostJs = '';
for (const o of (Array.isArray(built) ? built : [built]) as Rolldown.RolldownOutput[]) for (const item of o.output) if (item.type === 'chunk') hostJs += item.code;
const template = readFileSync(here('../check/index.html'), 'utf8');
const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const hostPage = (appHtml: string) =>
  template
    .replace('<!--check-config-->', () => `<script>window.__CHECK__ = ${json({ appHtml: withHostCsp(appHtml) })};</script>`)
    .replace('<!--check-host-script-->', () => `<script type="module">${hostJs.replace(/<\/(script)/gi, '<\\/$1')}</script>`);

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
const checks: Check[] = [];
const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail });

const browser = await chromium.launch();

async function open(appHtml: string) {
  const context = await browser.newContext({ viewport: { width: 760, height: 900 } });
  const escaped: string[] = [];
  // Anything that reaches the network is a failure: the page should talk only through the MCP bridge.
  await context.route('**/*', async (route) => {
    escaped.push(route.request().url());
    await route.abort();
  });
  const page = await context.newPage();
  const csp: string[] = [];
  const errors: string[] = [];
  page.on('console', (m) => {
    const t = m.text();
    if (/Content Security Policy/i.test(t)) csp.push(t.slice(0, 240));
    else if (m.type() === 'error') errors.push(t.slice(0, 240));
  });
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 240)));
  await page.setContent(hostPage(appHtml), { waitUntil: 'load' });
  let frame: Frame | undefined;
  for (let i = 0; i < 50 && frame === undefined; i += 1) {
    frame = page.frames().find((f) => f !== page.mainFrame());
    if (frame === undefined) await page.waitForTimeout(100);
  }
  if (frame === undefined) throw new Error('the widget frame never appeared');
  return { context, page, frame, escaped, csp, errors };
}

const hostState = (page: Page) => page.evaluate(() => (window as unknown as { __CHECK_STATE__: { toolCalls: string[]; seen: string[] } }).__CHECK_STATE__);

// 1 to 4: the lifted widget.
{
  const { context, page, frame, escaped, csp, errors } = await open(lifted.html);
  // Exact text: the row's title also appears inside its Acknowledge button.
  const shown = await frame.getByText('Disk almost full', { exact: true }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
  check('Renders with Cordon data inside its own providers', shown && (await frame.getByRole('heading', { name: 'Alerts for northwind' }).count()) === 1, shown ? 'team read from the route; React Query, theme and store all present' : `errors: ${errors.join(' | ')}`);
  const body = (await frame.locator('body').textContent()) ?? '';
  check('A field Cordon withheld is not on the page', !body.includes('legacy plan') && !body.includes('Escalated by sales'));
  check('Only the widget, not the rest of the app', !body.includes('Settings') && !body.includes('Pick a page'));
  await page.locator('iframe[data-check=app]').screenshot({ path: join(out, 'lifted.png') });
  const button = frame.getByRole('button', { name: 'Acknowledge Disk almost full' });
  if ((await button.count()) > 0) await button.click();
  const acked = await button.waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
  check('A click goes through to Cordon and the list refreshes', acked && (await frame.getByText('acknowledged', { exact: true }).count()) === 1);
  await frame.getByRole('checkbox').check();
  const filtered = await frame.getByText('Slow checkout', { exact: true }).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
  check("The app's store works (High only filter)", filtered);
  await page.locator('iframe[data-check=app]').screenshot({ path: join(out, 'after-click.png') });
  const state = await hostState(page);
  const blocked = await frame.evaluate(() => (globalThis as unknown as { __CORDON_NET__?: { blocked: string[] } }).__CORDON_NET__?.blocked ?? []);
  check('Every API call went to Cordon through the MCP bridge', state.toolCalls.length > 0 && state.toolCalls.every((t) => t === 'facet_http') && state.seen.includes('POST /v1/teams/northwind/alerts/a1/acknowledge'), state.seen.join(', '));
  check("The app's start-up analytics were refused in the page", blocked.length === 1 && blocked[0] === 'https://telemetry.watchpost.example/v1/events', blocked.join(', '));
  check('Nothing reached the network', escaped.length === 0 && csp.length === 0, [...escaped, ...csp].join(' | '));
  await context.close();
}

// 5: no network layer, so the app calls its API directly; the host's CSP must refuse it.
{
  const { context, frame, escaped, csp } = await open(bare.html);
  const failed = await frame.getByText('Could not load alerts.').waitFor({ timeout: 10_000 }).then(() => true, () => false);
  check("Without Cordon's layer, the host's CSP still refuses the app's own calls", failed && escaped.length === 0 && csp.length > 0, `${String(csp.length)} CSP refusal(s), ${String(escaped.length)} request(s) on the network`);
  await context.close();
}
await browser.close();

const lines = [
  '# Watchpost alerts table, lifted into an agent',
  '',
  `Page: ${String(Math.round(lifted.bytes / 1024))} KiB, one file. Router found and swapped: ${lifted.router}.`,
  '',
  ...checks.map((c) => `- ${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail === '' ? '' : `: ${c.detail}`}`),
  '',
  'Screenshots: lifted.png, after-click.png',
  '',
];
const report = lines.join('\n');
writeFileSync(join(out, 'report.md'), report);
process.stdout.write(report);
process.exit(checks.every((c) => c.ok) ? 0 : 1);
