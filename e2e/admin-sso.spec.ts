// The admin console as a company deploys it: admins sign in with the company's IdP (a test OIDC provider
// here), and Cordon takes their role from the token. A finance manager reads her own tenant's log and
// opens what a person saw, which is logged; a support agent gets no admin access; a platform admin
// reads every tenant and reviews manifest changes.
import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const IDP = 'http://127.0.0.1:5190';
const PROXY = 'http://127.0.0.1:4300';
const CONSOLE = 'http://127.0.0.1:5181/';

/** An access token for someone, the way any app at Acme would get one: code flow with PKCE. */
async function tokenFor(sub: string): Promise<string> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the test IdP and proxy run on loopback in CI
  const r = await fetch(`${IDP}/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ redirect_uri: CONSOLE, state: 's', code_challenge: challenge, sub }) });
  const code = new URL(r.headers.get('location') ?? '').searchParams.get('code') ?? '';
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the test IdP and proxy run on loopback in CI
  const t = (await (await fetch(`${IDP}/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CONSOLE, client_id: 'cordon-console', code_verifier: verifier }) })).json()) as { access_token: string };
  return t.access_token;
}

const signInAs = async (page: Page, name: string) => {
  await page.goto(CONSOLE);
  await page.getByTestId('sso-sign-in').click();
  await expect(page).toHaveURL(/127\.0\.0\.1:5190\/authorize/);
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(/127\.0\.0\.1:5181\/$/);
};

test('a finance manager signs in with the company IdP, reads her tenant\'s log and opens what a person saw', async ({ page }) => {
  // Sam (support) uses an agent at Northwind: one render through the proxy.
  const sam = await tokenFor('sam@northwind');
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the test IdP and proxy run on loopback in CI
  const render = await fetch(`${PROXY}/v1/render`, { method: 'POST', headers: { authorization: `Bearer ${sam}`, 'content-type': 'application/json' }, body: JSON.stringify({ widget: 'invoices', params: { customer: 'LUMEN-114' } }) });
  expect(render.status).toBe(200);

  await signInAs(page, 'Fiona Park');
  await expect(page.getByTestId('admin-who')).toContainText('Fiona Park');
  // The pilot overview opens first, with its success criteria checked against the log.
  await expect(page.getByTestId('pov-overview')).toContainText('Pilot at northwind');
  await expect(page.getByTestId('pov-criteria')).toContainText('Every screen and action is in a log that verifies');
  await page.getByTestId('pov-nav-activity').click();
  await expect(page.getByTestId('admin-chain')).toContainText('chain verified');
  await expect(page.getByTestId('admin-tenant')).toHaveCount(0);
  const row = page.getByTestId('admin-audit').getByRole('row').filter({ hasText: 'sam@northwind' }).filter({ hasText: 'render' }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'What they saw' }).click();
  await expect(page.getByTestId('admin-snapshot-screen')).toBeVisible();
  await page.getByTestId('admin-snapshot-raw').click();
  await expect(page.getByTestId('admin-snapshot')).toContainText('"widget": "invoices"');
  await page.keyboard.press('Escape');
  // Opening it was written to the same log, under her name.
  await expect(page.getByTestId('admin-audit').getByRole('row').filter({ hasText: 'viewed by admin' }).first()).toContainText('fiona@northwind');
  await expect(page.getByTestId('admin-chain')).toContainText('chain verified');
  // No rights to change the rules, but she can read who sees what, check the integrations and get the report.
  await expect(page.getByTestId('pov-nav-rules')).toHaveCount(0);
  await page.getByTestId('pov-nav-access').click();
  await expect(page.getByTestId('pov-access-invoices')).toContainText('masked');
  await page.getByTestId('pov-nav-integrations').click();
  await expect(page.getByTestId('pov-health-keys')).toContainText('answering');
  await page.getByTestId('pov-nav-report').click();
  await expect(page.getByTestId('pov-report-result')).toContainText('success criteria met');

  await page.getByTestId('sign-out').click();
  await expect(page.getByTestId('sso-sign-in')).toBeVisible();
});

test('a support agent has no admin access, and a platform admin sees every tenant and the manifest', async ({ page }) => {
  await signInAs(page, 'Sam Reyes');
  await expect(page.getByTestId('admin-error')).toContainText('no Cordon admin permissions');
  await page.getByRole('button', { name: 'Sign out' }).click();

  await signInAs(page, 'Ada Brooks');
  await expect(page.getByTestId('admin-who')).toContainText('Ada Brooks');
  await page.getByTestId('admin-tenant').selectOption('globex');
  await page.getByTestId('pov-nav-activity').click();
  await expect(page.getByTestId('admin-chain')).toContainText('chain verified');
  await page.getByTestId('pov-nav-rules').click();
  await expect(page.getByTestId('admin-manifest-text')).toHaveValue(/widgets:/);
  await expect(page.getByTestId('admin-propose')).toBeVisible();
});
