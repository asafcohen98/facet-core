import { expect, test } from '@playwright/test';

/** M0 demo moment: `pnpm dev` brings up every service and front end. */
const probes = [
  { service: 'gateway', url: 'http://127.0.0.1:4000/healthz' },
  { service: 'mcp-server', url: 'http://127.0.0.1:4100/healthz' },
  { service: 'demo-vendor-api', url: 'http://127.0.0.1:4200/healthz' },
];

for (const p of probes) {
  test(`${p.service} is healthy`, async ({ request }) => {
    const res = await request.get(p.url);
    expect(res.ok()).toBe(true);
    expect(await res.json()).toEqual({ status: 'ok', service: p.service });
  });
}

test('studio renders', async ({ page }) => {
  await page.goto('http://127.0.0.1:5173/');
  await expect(page.getByRole('heading', { name: 'Facet Studio' })).toBeVisible();
  await expect(page.getByTestId('studio-sections').getByRole('listitem')).toHaveCount(6);
  await page.screenshot({ path: 'docs/shots/m0-studio.png', fullPage: true });
});

test('demo vendor UI (Storybook) is up', async ({ request }) => {
  // Since M1 the vendor UI's dev server is its Storybook; M1's spec checks the components.
  const res = await request.get('http://127.0.0.1:5174/index.json');
  expect(res.ok()).toBe(true);
  expect(Object.keys((await res.json()).entries).length).toBeGreaterThan(0);
});

test('demo customer renders', async ({ page }) => {
  await page.goto('http://127.0.0.1:5175/');
  await expect(page.getByRole('heading', { name: 'Acme Bank · Security overview' })).toBeVisible();
});
