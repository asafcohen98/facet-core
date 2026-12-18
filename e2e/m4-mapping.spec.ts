import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * M4 demo moment: spec + components in, bindings out, no glue code. The Studio's mapping page renders
 * Halvard's own Carbon components (HostsTable, AlertFeed, RiskCard) with live Halvard API data read
 * through the Facet gateway, bound only by the generated config/mappings/halvard/mapping.json, and says
 * how sure the mapper is about each binding and which ones a person should review.
 */
const STUDIO = 'http://127.0.0.1:5173';
const GATEWAY = 'http://127.0.0.1:4000';
const SHOTS = resolve(import.meta.dirname, '../docs/shots');
const MAPPING = JSON.parse(readFileSync(resolve(import.meta.dirname, '../config/mappings/halvard/mapping.json'), 'utf8')) as {
  mappings: { resource: string; component: string; bindings: unknown[]; events: unknown[]; review: string[] }[];
};

interface Host { id: string; hostname: string; status: 'online' | 'isolated'; risk_score: number; os: string }
interface AlertRec { id: string; title: string; severity: string; status: string }

test('Halvard components render live API data through the generated mapping', async ({ page, request }) => {
  const token = ((await (await request.post(`${STUDIO}/api/facet-session`, { data: { as: 'soc-lead' } })).json()) as { token: string }).token;
  const read = async <T,>(path: string) =>
    ((await (await request.get(`${GATEWAY}/v1/upstreams/halvard${path}`, { headers: { authorization: `Bearer ${token}` } })).json()) as { data: T[] }).data;
  const hosts = await read<Host>('/hosts?limit=200');
  const alerts = await read<AlertRec>('/alerts?limit=200');

  await page.goto(`${STUDIO}/mapping`); // live data: relative times use the real clock
  const total = MAPPING.mappings.reduce((n, m) => n + m.bindings.length + m.events.length, 0);
  await expect(page.getByTestId('binding-count')).toHaveText(String(total));
  await expect(page.getByTestId('review-count')).toHaveText(String(MAPPING.mappings.reduce((n, m) => n + m.review.length, 0)));

  // HostsTable: every host, its name, and the enum map (isolated → "Contained").
  const table = page.getByTestId('preview-hosts-HostsTable');
  await expect(table.locator('tbody tr')).toHaveCount(hosts.length);
  const isolated = hosts.find((h) => h.status === 'isolated');
  const online = hosts.find((h) => h.status === 'online');
  if (!isolated || !online) throw new Error('seed needs one isolated and one online host');
  await expect(table.locator('tbody tr', { hasText: isolated.hostname })).toContainText('Contained');
  await expect(table.locator('tbody tr', { hasText: online.hostname })).toContainText('Active');
  await expect(table.locator('tbody tr', { hasText: online.hostname })).toContainText(online.os);

  // AlertFeed: severity mapped to Halvard levels; titles shown as text.
  const feed = page.getByTestId('preview-alerts-AlertFeed');
  await expect(feed.locator('li')).toHaveCount(alerts.length);
  const critical = alerts.find((a) => a.severity === 'critical');
  if (critical) await expect(feed.locator('li', { hasText: critical.title }).first()).toContainText('Sev 1');
  // The hostile-HTML fixture stays text: no injected element appears.
  await expect(feed.locator('img, script, iframe')).toHaveCount(0);

  // RiskCard: one record.
  const first = hosts[0];
  if (!first) throw new Error('no hosts');
  const card = page.getByTestId('preview-hosts-RiskCard');
  await expect(card).toContainText(first.hostname);
  await expect(card).toContainText(String(first.risk_score));

  // Review flags: what stage 1 is unsure of is shown, not hidden.
  const alertsTable = page.getByTestId('mapping-alerts-AlertFeed');
  await expect(alertsTable.locator('[data-event="onAcknowledge"]')).toHaveAttribute('data-review', 'true');
  await expect(alertsTable.locator('[data-event="onAcknowledge"]')).toContainText('Resolve alert');
  await expect(page.getByTestId('mapping-hosts-HostsTable').locator('[data-review]')).toHaveCount(0);

  await page.getByTestId('mapping-hosts-HostsTable').locator('..').locator('..').screenshot({ path: `${SHOTS}/m4-hosts-mapping.png` });
  await page.screenshot({ path: `${SHOTS}/m4-mapping.png`, fullPage: true });
});

test('the vendor CSS stays on the mapping page', async ({ page }) => {
  await page.goto(`${STUDIO}/gallery`);
  await expect(page.locator('h1').first()).toBeVisible();
  const carbon = await page.evaluate(() => [...document.styleSheets].some((s) => {
    try {
      return [...s.cssRules].some((r) => r.cssText.includes('.cds--'));
    } catch {
      return false;
    }
  }));
  expect(carbon).toBe(false);
});
