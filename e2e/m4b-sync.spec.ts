import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * M4b demo moment: contracts change, embeds don't break. Halvard ships a new API release (hostname is
 * renamed host_name, hosts gain a site field, the informational alert severity is retired) and a new
 * component library release (HostsTable rows renamed name → label). This test applies all four changes
 * by running Facet's sync, then starts a second stack on that synced configuration: the next-release
 * Halvard API, a gateway and a Studio. No code is edited between the two stacks.
 *
 * - The hosts element moves to 1.1.0 automatically: the new mapping binds label ← host_name.
 * - An embed pinned to 1.0.0 still gets hostname and its own components (compatibility layer).
 * - The removed enum value opens a review item; the alerts element keeps serving 1.0.0.
 * - M5: Acme Bank's two customer apps, built before the sync and not rebuilt, run against the same stack.
 *   Their generated wrappers are pinned to 1.0.0 and keep working; `?version=current` follows 1.1.0 and
 *   renders with the library release that version's mapping names.
 */
const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = resolve(ROOT, 'docs/shots');
const PORTS = { api: 4210, gateway: 4010, studio: 5183, customer: 5185, elements: 5186 } as const;
const GATEWAY = `http://127.0.0.1:${PORTS.gateway}`;
const STUDIO = `http://127.0.0.1:${PORTS.studio}`;
const CUSTOMER = `http://127.0.0.1:${PORTS.customer}`;
const ELEMENTS = `http://127.0.0.1:${PORTS.elements}`;

test.describe.configure({ mode: 'serial' });

let dir: string;
const procs: ChildProcess[] = [];
let syncOutput = '';

function start(cmd: string, args: string[], env: Record<string, string>) {
  const p = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, detached: true, stdio: 'ignore' });
  procs.push(p);
}

async function ready(url: string, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`${url} did not become ready`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = mkdtempSync(join(tmpdir(), 'facet-m4b-'));
  cpSync(join(ROOT, 'config'), join(dir, 'config'), { recursive: true });
  mkdirSync(join(dir, 'specs'));
  cpSync(join(ROOT, 'specs/halvard.json'), join(dir, 'specs/halvard.json'));

  // The four contract changes, applied by sync: no code or config is edited by hand.
  syncOutput = execFileSync('pnpm', ['-s', 'sync', 'halvard',
    '--spec', 'specs/releases/halvard-next.json', '--contracts', 'specs/releases/halvard-ui-next.contracts.json',
    '--config', join(dir, 'config'), '--spec-root', dir], { cwd: ROOT, encoding: 'utf8' });

  const tsx = join(ROOT, 'node_modules/.bin/tsx');
  start(tsx, ['apps/demo-vendor-api/src/main.ts'], { DEMO_VENDOR_API_PORT: String(PORTS.api), HALVARD_RELEASE: 'next', LOG_LEVEL: 'warn' });
  start(tsx, ['packages/gateway/src/main.ts'], {
    GATEWAY_PORT: String(PORTS.gateway), FACET_STORE: 'memory', FACET_CONFIG_DIR: join(dir, 'config'), FACET_SPEC_ROOT: dir,
    HALVARD_URL: `http://127.0.0.1:${PORTS.api}`, FACET_ALLOWED_ORIGINS: [STUDIO, CUSTOMER, ELEMENTS].join(','), LOG_LEVEL: 'warn',
  });
  start('pnpm', ['--filter', '@facet-app/studio', 'exec', 'vite', '--port', String(PORTS.studio)], {
    FACET_GATEWAY_URL: GATEWAY, FACET_CONFIG_DIR: join(dir, 'config'), FACET_SPEC_ROOT: dir, FACET_VITE_CACHE_DIR: join(dir, 'vite-cache'),
  });
  start('pnpm', ['--filter', '@facet/wrappers', 'exec', 'vite'], {
    FACET_ELEMENTS_PORT: String(PORTS.elements), FACET_EMBED_ORIGINS: CUSTOMER, FACET_GATEWAYS: GATEWAY, FACET_VITE_CACHE_DIR: join(dir, 'vite-cache-elements'),
  });
  start('pnpm', ['--filter', '@facet-app/demo-customer', 'exec', 'vite', '--port', String(PORTS.customer)], {
    FACET_GATEWAY_URL: GATEWAY, FACET_ELEMENTS_URL: ELEMENTS, FACET_VITE_CACHE_DIR: join(dir, 'vite-cache-customer'),
  });
  await ready(`http://127.0.0.1:${PORTS.api}/readyz`);
  await ready(`${GATEWAY}/readyz`);
  await ready(`${STUDIO}/`);
  await ready(`${ELEMENTS}/mount.js`);
  await ready(`${CUSTOMER}/`);
});

test.afterAll(() => {
  for (const p of procs) {
    try {
      if (p.pid !== undefined) process.kill(-p.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('sync classifies the four changes: hosts published automatically, alerts held for review', () => {
  expect(syncOutput).toContain('field-renamed');
  expect(syncOutput).toContain('"field":"site"');
  expect(syncOutput).toContain('prop-renamed');
  expect(syncOutput).toContain('"value":"informational"');
  expect(syncOutput).toContain('element halvard.hosts 1.0.0 → 1.1.0');
  expect(syncOutput).not.toContain('element halvard.alerts');
  const hosts = JSON.parse(readFileSync(join(dir, 'config/manifests/halvard/hosts.json'), 'utf8')) as { lifecycle: { version: string; changelog: { version: string; renames?: unknown[] }[] } };
  expect(hosts.lifecycle.version).toBe('1.1.0');
  expect(hosts.lifecycle.changelog.at(-1)?.renames).toEqual([{ from: 'hostname', to: 'host_name' }]);
});

test('the Studio follows the new version with no code change, and shows what waits for review', async ({ page }) => {
  const token = ((await (await fetch(`${STUDIO}/api/facet-session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ as: 'soc-lead' }) })).json()) as { token: string }).token;
  const hosts = ((await (await fetch(`${GATEWAY}/v1/upstreams/halvard/hosts?limit=200`, { headers: { authorization: `Bearer ${token}` } })).json()) as { data: { host_name: string; status: string }[] }).data;
  expect(hosts.length).toBeGreaterThan(0);
  expect(Object.keys(hosts[0] ?? {})).not.toContain('site'); // new field: hidden until classified

  await page.goto(`${STUDIO}/mapping`);
  const hostsCard = page.locator('[data-element="halvard.hosts"]').first();
  await expect(hostsCard).toHaveAttribute('data-element-version', '1.1.0');
  const table = page.getByTestId('preview-hosts-HostsTable');
  await expect(table.locator('tbody tr')).toHaveCount(hosts.length);
  const isolated = hosts.find((h) => h.status === 'isolated');
  if (!isolated) throw new Error('seed needs an isolated host');
  await expect(table.locator('tbody tr', { hasText: isolated.host_name })).toContainText('Contained');
  await expect(page.getByTestId('mapping-hosts-HostsTable').locator('[data-binding="rows[].label"]')).toBeVisible();
  await expect(page.getByTestId('preview-hosts-RiskCard')).toContainText(hosts[0]?.host_name ?? '?');

  // The removed enum value is a review item, not a broken page: alerts keep serving 1.0.0 and render.
  await expect(page.locator('[data-element="halvard.alerts"]')).toHaveAttribute('data-element-version', '1.0.0');
  await expect(page.getByTestId('preview-alerts-AlertFeed').locator('li').first()).toBeVisible();
  const reviews = page.getByTestId('sync-reviews');
  await expect(reviews).toContainText('informational');
  await expect(reviews.locator('[data-review-kind="classify"]')).toContainText('Site');
  await expect(page.getByText('Component not available')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/m4b-synced.png`, fullPage: true });
});

test('an embed pinned to 1.0.0 keeps its shape and its components', async ({ page }) => {
  const token = ((await (await fetch(`${STUDIO}/api/facet-session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ as: 'soc-lead' }) })).json()) as { token: string }).token;
  const pinned = (await (await fetch(`${GATEWAY}/v1/upstreams/halvard/hosts?limit=200`, { headers: { authorization: `Bearer ${token}`, 'facet-element-version': '1.0.0' } })).json()) as { data: { hostname?: string; host_name?: string }[] };
  expect(pinned.data[0]?.hostname).toBeTruthy();
  expect(pinned.data[0]?.host_name).toBeUndefined();

  await page.goto(`${STUDIO}/mapping?pin=1.0.0`);
  await expect(page.getByTestId('pinned')).toBeVisible();
  await expect(page.locator('[data-element="halvard.hosts"]').first()).toHaveAttribute('data-element-version', '1.0.0');
  await expect(page.getByTestId('mapping-hosts-HostsTable').locator('[data-binding="rows[].name"]')).toBeVisible();
  const table = page.getByTestId('preview-hosts-HostsTable');
  await expect(table.locator('tbody tr')).toHaveCount(pinned.data.length);
  await expect(table.locator('tbody tr').first()).toContainText(pinned.data[0]?.hostname ?? '?');
  await page.getByTestId('mapping-hosts-HostsTable').locator('..').locator('..').screenshot({ path: `${SHOTS}/m4b-pinned.png` });
});

/** Hosts as an embed at `pin` receives them (the field names that version's mapping reads). */
async function hostsAt(pin: string): Promise<{ hostname?: string; host_name?: string }[]> {
  const token = ((await (await fetch(`${STUDIO}/api/facet-session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ as: 'soc-lead' }) })).json()) as { token: string }).token;
  const res = await fetch(`${GATEWAY}/v1/upstreams/halvard/hosts?limit=200`, { headers: { authorization: `Bearer ${token}`, 'facet-element-version': pin } });
  return ((await res.json()) as { data: { hostname?: string; host_name?: string }[] }).data;
}

/** Elements load the first page of a list (the element core's page size). */
const PAGE = 100;

for (const app of [{ name: 'React app', path: '/' }, { name: 'plain HTML page', path: '/plain.html' }]) {
  test(`customer ${app.name}: unchanged embeds stay on 1.0.0; ?version=current follows 1.1.0`, async ({ page }) => {
    const pinned = await hostsAt('1.0.0');
    const current = await hostsAt('1.1.0');
    const sep = app.path.includes('?') ? '&' : '?';

    // As generated (pinned to 1.0.0): the old shape through the compatibility layer, the old components.
    await page.goto(`${CUSTOMER}${app.path}${sep}as=soc-lead`);
    const hosts = page.getByTestId('hosts');
    await expect(hosts.locator('tbody tr')).toHaveCount(Math.min(pinned.length, PAGE));
    await expect(hosts.locator('tbody tr td:first-child').first()).toHaveText(pinned[0]?.hostname ?? '?');
    await expect(page.getByTestId('element-events')).toContainText('ready: halvard.hosts v1.0.0');
    // The retired alert severity is held for review: alerts keep serving 1.0.0 and render.
    await expect(page.getByTestId('element-events')).toContainText('ready: halvard.alerts v1.0.0');
    await expect(page.getByTestId('alerts').locator('[data-facet-state="ready"]')).toBeVisible();

    // Following the current version: renamed field, renamed component prop, next library release.
    await page.goto(`${CUSTOMER}${app.path}${sep}as=soc-lead&version=current`);
    await expect(hosts.locator('tbody tr')).toHaveCount(Math.min(current.length, PAGE));
    await expect(hosts.locator('tbody tr td:first-child').first()).toHaveText(current[0]?.host_name ?? '?');
    await expect(page.getByTestId('element-events')).toContainText('ready: halvard.hosts v1.1.0');
    // The new field is not shown before it is classified, and nothing failed to render.
    await expect(hosts).not.toContainText('site');
    await expect(page.locator('[data-facet-state="failed"]')).toHaveCount(0);
    if (app.path === '/plain.html') {
      const frame = page.frameLocator('[data-testid="hosts-frame"] iframe');
      await page.getByTestId('hosts-frame').scrollIntoViewIfNeeded();
      await expect(frame.locator('tbody tr td:first-child').first()).toHaveText(current[0]?.host_name ?? '?');
    } else {
      await page.screenshot({ path: `${SHOTS}/m5-synced-react.png` });
    }
  });
}
