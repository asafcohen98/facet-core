// The admin console as a vendor deploys it: admins sign in with the IdP (a test OIDC provider here), and
// Cordon takes their role from the token. The console is a backoffice with counts, not customer data:
// a customer's finance manager sees her own company's numbers but no log or approvals here (she has
// those in the vendor's app); a support agent gets no admin access; the vendor's platform admin sees
// every customer's counts and reviews manifest changes, never a customer's log.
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

test('a finance manager signs in with the company IdP and sees her company\'s numbers, with no log or approvals in the console', async ({ page }) => {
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
  await expect(page.getByTestId('pov-chain')).toContainText('log verified');
  await expect(page.getByTestId('admin-tenant')).toHaveCount(0);
  // The log's entries and the approvals are hers to read in the vendor's app, not here.
  await expect(page.getByTestId('pov-nav-activity')).toHaveCount(0);
  // The vendor's setup and every customer's log counts are the vendor's own staff's, not hers.
  await expect(page.getByTestId('pov-nav-stack')).toHaveCount(0);
  await expect(page.getByTestId('pov-nav-logs')).toHaveCount(0);
  await expect(page.getByTestId('pov-nav-approvals')).toHaveCount(0);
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

test('a support agent has no admin access, and a platform admin sees every customer\'s counts and the manifest', async ({ page }) => {
  await signInAs(page, 'Sam Reyes');
  await expect(page.getByTestId('admin-error')).toContainText('no Cordon admin permissions');
  await page.getByRole('button', { name: 'Sign out' }).click();

  await signInAs(page, 'Ada Brooks');
  await expect(page.getByTestId('admin-who')).toContainText('Ada Brooks');
  await page.getByTestId('admin-tenant').selectOption('globex');
  await expect(page.getByTestId('pov-overview')).toContainText('Pilot at globex');
  await expect(page.getByTestId('pov-nav-activity')).toHaveCount(0);
  // Counts only: the customer's log itself is refused to the vendor's staff.
  const ada = await tokenFor('ada@acme');
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the test IdP and proxy run on loopback in CI
  expect((await fetch(`${PROXY}/v1/admin/audit?tenant=globex`, { headers: { authorization: `Bearer ${ada}` } })).status).toBe(403);
  await page.getByTestId('pov-nav-rules').click();
  await expect(page.getByTestId('admin-manifest-text')).toHaveValue(/widgets:/);
  await expect(page.getByTestId('admin-propose')).toBeVisible();

  // A check of a lifted widget, sent the way `widget:extract --check --publish` sends it, on the Widgets page.
  const report = {
    widget: 'Watchpost alerts', bytes: 210_000, router: 'react-router', rendered: { text: 400, errors: [] },
    calls: [
      { call: 'GET /v1/teams/northwind/alerts', operationId: 'listTeamAlerts', usedBy: ['widget alerts (list)'], answer: 'sample', status: 200 },
      { call: 'GET /v1/teams/northwind/alerts.csv', usedBy: [], answer: 'unmapped', status: 404 },
    ],
    buttons: [{ label: 'Export CSV', calls: ['GET /v1/teams/northwind/alerts.csv'], errors: [], blocked: [] }],
    blocked: [], escaped: [], hostUse: [],
    findings: [
      { level: 'fail', area: 'button', message: '"Export CSV" will not work inside an agent.' },
      { level: 'ok', area: 'render', message: 'It renders inside the app\'s own providers.' },
    ],
    passed: false,
  };
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the test IdP and proxy run on loopback in CI
  const sent = await fetch(`${PROXY}/v1/admin/widget-checks`, { method: 'POST', headers: { authorization: `Bearer ${ada}`, 'content-type': 'application/json' }, body: JSON.stringify({ report, source: 'e2e' }) });
  expect(sent.status).toBe(201);
  await page.getByTestId('pov-nav-widgets').click();
  await expect(page.getByTestId('widgets-verdict')).toHaveText(/1 problem/i);
  await expect(page.getByTestId('widgets-findings-fail')).toContainText('Export CSV');
  await expect(page.getByTestId('widgets-calls')).toContainText('not mapped');
});

test("the vendor's platform admin sees the whole setup, connects a widget from the API and sees every customer's log at a glance", async ({ page }) => {
  // A customer's admin may not read the vendor's setup.
  const fiona = await tokenFor('fiona@northwind');
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the test IdP and proxy run on loopback in CI
  expect((await fetch(`${PROXY}/v1/admin/stack`, { headers: { authorization: `Bearer ${fiona}` } })).status).toBe(403);

  await signInAs(page, 'Ada Brooks');
  // The stack, read from cordon.yaml: the app's frameworks, the API, the sign-in, and each part checked now.
  await page.getByTestId('pov-nav-stack').click();
  await expect(page.getByTestId('stack-parts')).toBeVisible();
  await expect(page.getByTestId('stack-frontend')).toContainText('React, Angular');
  await expect(page.getByTestId('stack-api')).toContainText('answering');
  await expect(page.getByTestId('stack-signIn')).toContainText('OIDC');
  await expect(page.getByText('Read from')).toBeVisible();

  // Integrations: where customers connect their AI hosts.
  await page.getByTestId('pov-nav-integrations').click();
  await expect(page.getByTestId('integrations-mcp-url')).toHaveText('https://mcp.acme.example/mcp');
  await expect(page.getByTestId('integrations-agents')).toContainText('ChatGPT');

  // Connect a widget: drafted from the API with safe defaults, proposed for a second admin's approval,
  // then the command that lifts the vendor's own component in CI.
  await page.getByTestId('pov-nav-widgets').click();
  await page.getByTestId('connect-widget-open').click();
  await expect(page.getByTestId('api-record-credits')).toContainText('shown as credits');
  await page.getByTestId('draft-credits').click();
  await expect(page.getByTestId('widget-draft')).toContainText('credits_2');
  await page.getByTestId('propose-widget').click();
  await expect(page.getByTestId('widget-proposed')).toContainText('second admin');
  await page.getByTestId('connect-app').selectOption({ label: 'Watchpost (Angular) (angular)' });
  await page.getByTestId('connect-file').fill('src/app/alerts-table.ts');
  await page.getByTestId('connect-export').fill('AlertsTable');
  await page.getByTestId('connect-route').fill('/teams/northwind/alerts');
  await page.getByTestId('connect-pattern').fill('/teams/:teamId/alerts');
  await expect(page.getByTestId('connect-command')).toContainText('pnpm widget:extract --app apps/watchpost-angular --widget src/app/alerts-table.ts#AlertsTable');
  await expect(page.getByTestId('connect-command')).toContainText('--publish');
  // The connect flow sits in a dialog; close it to go back to the console.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('connect-command')).toBeHidden();

  // Every customer's log: whether it verifies and how much it holds, counts only.
  await page.getByTestId('pov-nav-logs').click();
  await expect(page.getByTestId('activity-northwind')).toContainText('verifies');
  await expect(page.getByTestId('activity-globex')).toBeVisible();
});

test('the console served by the proxy itself, as the hosted control plane runs it, loads under its own page policy', async ({ page }) => {
  const refused: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text()); });
  const res = await page.goto(PROXY);
  expect(res?.headers()['content-security-policy']).toContain("script-src 'self'");
  await expect(page.getByTestId('sso-sign-in')).toBeVisible();
  expect(refused).toEqual([]);
});
