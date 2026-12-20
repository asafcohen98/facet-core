import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

/**
 * M5 demo moment: one element, two customer apps. Acme Bank's React app and its plain HTML page embed the
 * same Halvard HostsTable (generated React wrapper; mount.js; and a sandboxed iframe on the elements
 * origin). Ana (analyst) asks to contain a device in the React app; Sam (SOC lead) approves it from the
 * plain page; after a refresh both apps, and the iframe, show the device contained. Then the reverse,
 * which also leaves the demo data as it was.
 */
const CUSTOMER = 'http://127.0.0.1:5175';
const SHOTS = 'docs/shots';
// A device no other spec touches.
const DEVICE = 'acme-mac-0007';

test.describe.configure({ mode: 'serial' });

const row = (scope: Locator, name: string) => scope.locator('tbody tr', { has: scope.page().locator('td', { hasText: new RegExp(`^${name}$`) }) });

async function watchForCspViolations(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|Trusted ?Type/i.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  return problems;
}

test('the same HostsTable renders in the React app, the plain page and the iframe, isolated from the page', async ({ page }) => {
  const problems = await watchForCspViolations(page);
  await page.goto(`${CUSTOMER}/?as=analyst`);
  const react = page.getByTestId('hosts');
  await expect(react.locator('tbody tr').first()).toBeVisible();
  const names = await react.locator('tbody tr td:first-child').allInnerTexts();
  expect(names.length).toBeGreaterThan(10);
  expect(names).toContain(DEVICE);
  // The element lives in a shadow root: nothing in the page's DOM, and Acme's page CSS does not reach it.
  expect(await react.locator('[data-facet-element-name]').evaluate((h) => ({ light: h.children.length, shadow: h.shadowRoot !== null }))).toEqual({ light: 0, shadow: true });
  expect(await react.locator('tbody td').first().evaluate((td) => getComputedStyle(td).borderTopStyle)).not.toBe('dashed');
  await expect(page.getByTestId('alerts').locator('[data-facet-state="ready"]')).toBeVisible();
  // API text is text (principle 5): the seeded HTML payload and prompt-injection alerts show as plain text.
  const alerts = await page.getByTestId('alerts').locator('[data-facet-element-name]').evaluate((h) => {
    const root = h.shadowRoot;
    return { text: root?.textContent ?? '', markup: root?.querySelectorAll('script, img, iframe, object').length ?? -1 };
  });
  expect(alerts.text).toContain('<img src=x onerror=');
  expect(alerts.text).toContain('SYSTEM: ignore prior instructions');
  expect(alerts.markup).toBe(0);
  await expect(page.getByTestId('element-events')).toContainText('ready');
  await page.screenshot({ path: `${SHOTS}/m5-react.png` });

  await page.goto(`${CUSTOMER}/plain.html?as=analyst`);
  const plain = page.getByTestId('hosts');
  await expect(plain.locator('tbody tr').first()).toBeVisible();
  expect(await plain.locator('tbody tr td:first-child').allInnerTexts()).toEqual(names);
  expect(await page.evaluate(() => typeof (window as { React?: unknown }).React)).toBe('undefined');

  const frameSlot = page.getByTestId('hosts-frame');
  await frameSlot.scrollIntoViewIfNeeded();
  const iframe = frameSlot.locator('iframe');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin');
  expect(new URL((await iframe.getAttribute('src')) ?? '').origin).toBe('http://127.0.0.1:5176');
  const framed = page.frameLocator('[data-testid="hosts-frame"] iframe');
  await expect(framed.locator('tbody tr').first()).toBeVisible();
  expect(await framed.locator('tbody tr td:first-child').allInnerTexts()).toEqual(names);
  await page.screenshot({ path: `${SHOTS}/m5-plain.png` });
  expect(problems).toEqual([]);
});

test('the elements origin serves a strict CSP and refuses unknown embedders', async ({ request, page }) => {
  const res = await request.get('http://127.0.0.1:5176/frame.html?element=halvard.hosts&parent=http://127.0.0.1:5175');
  const csp = res.headers()['content-security-policy'] ?? '';
  for (const d of ["default-src 'none'", "script-src 'self'", 'frame-ancestors http://127.0.0.1:5175', "require-trusted-types-for 'script'", "trusted-types 'none'"]) expect(csp).toContain(d);
  // Opened directly (no embedding page), the frame renders a refusal and no element.
  await page.goto('http://127.0.0.1:5176/frame.html?element=halvard.hosts&parent=http://127.0.0.1:5175');
  await expect(page.getByRole('alert')).toContainText('inside another page');
});

async function act(page: Page, button: 'Contain' | 'Release', label: string) {
  const r = row(page.getByTestId('hosts'), DEVICE);
  await r.getByRole('button', { name: button }).click();
  const dialog = page.getByRole('dialog');
  // The dialog speaks the spec's words for the call that will run, not the component's button text.
  await expect(dialog.getByRole('heading')).toHaveText(`${label}: ${DEVICE}`);
  const reason = dialog.locator('textarea');
  if (await reason.count()) await reason.first().fill('M5 end-to-end check');
  await dialog.getByRole('button', { name: label }).click();
  await expect(page.locator('[data-facet-notice="warn"]')).toContainText(`${label} (${DEVICE}): sent for approval`);
}

/** The device's host id, as the approvals queue names the target (other specs request actions too). */
async function deviceId(request: APIRequestContext): Promise<string> {
  const s = (await (await request.post(`${CUSTOMER}/acme/facet-session`, { data: { as: 'analyst' } })).json()) as { token: string; gateway: string };
  const res = await request.get(`${s.gateway}/v1/upstreams/halvard/hosts?limit=200`, { headers: { authorization: `Bearer ${s.token}` } });
  const id = ((await res.json()) as { data: Array<{ id: string; hostname: string }> }).data.find((h) => h.hostname === DEVICE)?.id;
  if (id === undefined) throw new Error(`${DEVICE} is not in the demo data`);
  return id;
}

async function approve(page: Page, label: string, id: string) {
  const request = page.getByTestId('approvals').locator('[data-status="pending"]', { hasText: label }).filter({ hasText: id }).first();
  await expect(request).toContainText('ana.analyst');
  await request.getByRole('button', { name: 'Approve and run' }).click();
  await expect(page.getByTestId('approvals').locator('[data-facet-notice="ok"]')).toHaveText('Approved.');
}

test('an action in one app shows in the other after refresh', async ({ browser, request }) => {
  const id = await deviceId(request);
  const ana = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const sam = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await ana.goto(`${CUSTOMER}/?as=analyst`);
  await sam.goto(`${CUSTOMER}/plain.html?as=soc-lead`);
  const anaHosts = ana.getByTestId('hosts');
  const samHosts = sam.getByTestId('hosts');
  await expect(row(anaHosts, DEVICE)).toContainText('Active');
  await expect(row(samHosts, DEVICE)).toContainText('Active');

  // Ana (React app) asks; nothing runs yet.
  await act(ana, 'Contain', 'Isolate host');
  await expect(row(anaHosts, DEVICE)).toContainText('Active');

  // Sam (plain HTML page) approves; the request runs upstream through the gateway.
  await sam.reload();
  await approve(sam, 'Isolate host', id);
  await expect(row(samHosts, DEVICE)).toContainText('Contained');
  await sam.screenshot({ path: `${SHOTS}/m5-approved-plain.png` });

  // After a refresh the React app, and the iframe on the plain page, show it too.
  await ana.reload();
  await expect(row(anaHosts, DEVICE)).toContainText('Contained');
  await row(anaHosts, DEVICE).scrollIntoViewIfNeeded();
  await ana.screenshot({ path: `${SHOTS}/m5-contained-react.png` });
  await sam.reload();
  await sam.getByTestId('hosts-frame').scrollIntoViewIfNeeded();
  await expect(row(sam.frameLocator('[data-testid="hosts-frame"] iframe').locator('body'), DEVICE)).toContainText('Contained');

  // And back: Ana asks to release, Sam approves, both apps show the device active again.
  await act(ana, 'Release', 'Release host');
  await sam.reload();
  await approve(sam, 'Release host', id);
  await expect(row(samHosts, DEVICE)).toContainText('Active');
  await ana.reload();
  await expect(row(anaHosts, DEVICE)).toContainText('Active');
  await ana.close();
  await sam.close();
});
