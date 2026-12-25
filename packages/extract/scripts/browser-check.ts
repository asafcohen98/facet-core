// The browser half of the proof: `pnpm --filter @facet/extract browser-check [--app react|vue|svelte|angular] [--parts] [--out dir]`.
// It lifts Watchpost's alerts table with the extractor (the React app, or the same product written in Vue with
// vue-router, Pinia and Vue Query, in Svelte with svelte-spa-router, stores and Svelte Query, or in Angular with
// its router, HttpClient and TanStack Query), opens it in a stand-in MCP host with the host's CSP (no
// network at all), and checks in Chromium that:
//   1. the widget renders inside Watchpost's own providers, at the team's route, with data from the real
//      Cordon (proxy, Render and Action Gates, MCP server with facet_http);
//   2. a field the Render Gate withheld is not on the page;
//   3. a click (React Query mutation) and the store (a filter) work;
//   4. every request went to Cordon through the MCP bridge, the app's start-up analytics were refused,
//      and nothing at all reached the network; it asked nothing else of the host, and every call carried
//      the open view's key (the same call without it, as a model would make it, is refused);
//   5. with Cordon's network layer left out, the host's CSP still refuses the app's own API calls.
// With --parts the page goes into the agent in parts, as one too large for one file does (see parts.ts): a
// loader in the page asks Cordon for the app's code, and all of the above must still hold.
// It writes report.md and screenshots, and exits with 1 if any check fails.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, type Page } from '@playwright/test';
import { watchpostCordon } from '../check/cordon';
import { watchpostGateway } from '../check/gateway';
import { extractWidget } from '../src/build';
import { openInHost } from '../src/host';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const { values } = parseArgs({ options: { out: { type: 'string', default: 'widget-check' }, app: { type: 'string', default: 'react' }, parts: { type: 'boolean', default: false } } });
const EDITIONS = {
  react: { dir: 'watchpost', main: 'src/main.tsx', file: 'src/AlertsTable.tsx', exportName: 'AlertsTable', name: 'React', providers: 'React Query, theme and store' },
  vue: { dir: 'watchpost-vue', main: 'src/main.ts', file: 'src/AlertsTable.vue', exportName: 'default', name: 'Vue', providers: 'Vue Query, the theme plugin and Pinia' },
  svelte: { dir: 'watchpost-svelte', main: 'src/main.ts', file: 'src/AlertsTable.svelte', exportName: 'default', name: 'Svelte', providers: 'Svelte Query, the theme context and the store' },
  angular: { dir: 'watchpost-angular', main: 'src/main.ts', file: 'src/app/alerts-table.ts', exportName: 'AlertsTable', name: 'Angular', providers: 'TanStack Query over HttpClient, the injected theme and the signal store' },
} as const;
if (!Object.hasOwn(EDITIONS, values.app)) {
  process.stderr.write(`--app is ${Object.keys(EDITIONS).join(', ')}\n`);
  process.exit(2);
}
const edition = EDITIONS[values.app as keyof typeof EDITIONS];
const appDir = here(`../../../apps/${edition.dir}`);
const out = resolve(values.out);
mkdirSync(out, { recursive: true });

const lift = (withoutNetworkLayer: boolean) =>
  extractWidget({
    app: appDir,
    main: edition.main,
    widget: { file: join(appDir, edition.file), exportName: edition.exportName, route: '/teams/northwind/alerts', pattern: '/teams/:teamId/alerts' },
    apiOrigins: ['https://api.watchpost.example'],
    title: 'Watchpost alerts',
    withoutNetworkLayer,
    ...(values.parts ? { maxBytes: 1 } : {}),
  });
const lifted = await lift(false);
const bare = await lift(true);

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
const checks: Check[] = [];
const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail });
const own = process.env.CORDON_CHROMIUM;
const browser = await chromium.launch(own === undefined || own === '' ? {} : { executablePath: own, args: ['--no-sandbox', '--disable-gpu'] });

const hostState = async (page: Page) => page.evaluate(() => (window as unknown as { __CHECK_STATE__: { toolCalls: string[] } }).__CHECK_STATE__);

// 1 to 4: the lifted widget.
{
  const gateway = await watchpostCordon();
  const opened = await openInHost(browser, lifted.html, gateway.answer, undefined, gateway.open, lifted.parts);
  const { context, page, frame, escaped, csp, errors, blocked: readBlocked } = opened;
  // Exact text: the row's title also appears inside its Acknowledge button.
  const shown = await frame.getByText('Disk almost full', { exact: true }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
  check('Renders with Cordon data inside its own providers', shown && (await frame.getByRole('heading', { name: 'Alerts for northwind' }).count()) === 1, shown ? `team read from the route; ${edition.providers} all present` : `errors: ${errors.join(' | ') || 'none'}; the page shows: ${((await frame.locator('body').textContent({ timeout: 2000 }).catch(() => '')) ?? '').trim().slice(0, 200)}`);
  const body = (await frame.locator('body').textContent()) ?? '';
  check('A field the Render Gate withheld is not on the page', !body.includes('legacy plan') && !body.includes('Escalated by sales'));
  // What the person sees: a Vue router module still carries the other pages' components in the bundle
  // (inside the script), but they are never shown.
  const visible = await frame.locator('body').innerText();
  check('Only the widget, not the rest of the app', !visible.includes('Settings') && !visible.includes('Pick a page'));
  await page.locator('iframe[data-check=app]').screenshot({ path: join(out, 'lifted.png') });
  const button = frame.getByRole('button', { name: 'Acknowledge Disk almost full' });
  if ((await button.count()) > 0) await button.click({ timeout: 5000 }).catch(() => undefined);
  const acked = await button.waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
  check('A click goes through the Action Gate and the list refreshes', acked && (await frame.getByText('acknowledged', { exact: true }).count()) === 1 && gateway.backend.alerts[0]?.status === 'acknowledged');
  await frame.getByRole('checkbox').check({ timeout: 5000 }).catch(() => undefined);
  const filtered = await frame.getByText('Slow checkout', { exact: true }).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
  check("The app's store works (High only filter)", filtered);
  await page.locator('iframe[data-check=app]').screenshot({ path: join(out, 'after-click.png') });
  const state = await hostState(page);
  const blocked = await readBlocked();
  check('Every API call went to Cordon through the MCP bridge', state.toolCalls.includes('facet_http') && state.toolCalls.every((t) => t === 'facet_http' || (values.parts && t === 'facet_part')) && gateway.seen.includes('POST /v1/alerts/a1/acknowledge'), gateway.seen.join(', '));
  if (values.parts) {
    const asked = state.toolCalls.filter((t) => t === 'facet_part').length;
    check('The page came in parts, each from Cordon through the bridge', lifted.parts !== undefined && asked > 0, `${String(Math.round(lifted.bytes / 1024))} KiB page, ${String(Object.keys(lifted.parts ?? {}).length)} part(s), ${String(asked)} asked for`);
  }
  check("The app's start-up analytics were refused in the page", blocked.length === 1 && blocked[0] === 'https://telemetry.watchpost.example/v1/events', blocked.join(', '));
  check('Nothing reached the network', escaped.length === 0 && csp.length === 0, [...escaped, ...csp].join(' | '));
  const host = await opened.hostUse();
  check("It asked nothing of the agent's host beyond Cordon's bridge (no chat message, model context or other tool)", host.length === 0, host.join(' | '));
  const keyless = await opened.withoutView();
  const asModel = await gateway.asModel('/v1/teams/northwind/alerts');
  const refusedModel = asModel.isError === true && !JSON.stringify(asModel).includes('Disk almost full');
  check("Each call carried the open view's key, and the same call without it (as a model would make it) is refused", keyless.length === 0 && refusedModel, keyless.length > 0 ? `without the key: ${keyless.join(', ')}` : refusedModel ? 'refused' : JSON.stringify(asModel).slice(0, 200));
  await context.close();
  await gateway.close();
}

// 5: no network layer, so the app calls its API directly; the host's CSP must refuse it.
{
  const { context, frame, escaped, csp } = await openInHost(browser, bare.html, watchpostGateway().answer);
  const failed = await frame.getByText('Could not load alerts.').waitFor({ timeout: 10_000 }).then(() => true, () => false);
  check("Without Cordon's layer, the host's CSP still refuses the app's own calls", failed && escaped.length === 0 && csp.length > 0, `${String(csp.length)} CSP refusal(s), ${String(escaped.length)} request(s) on the network`);
  await context.close();
}
await browser.close();

const lines = [
  `# Watchpost alerts table (${edition.name}), lifted into an agent`,
  '',
  `Page: ${String(Math.round(lifted.bytes / 1024))} KiB, ${lifted.parts === undefined ? 'one file' : `with ${String(Object.keys(lifted.parts).length)} part(s) Cordon serves`}. Router found and swapped: ${lifted.router}.`,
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
