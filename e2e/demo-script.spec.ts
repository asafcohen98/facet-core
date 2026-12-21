// The investor demo, end to end in the console: live redaction, live blocks at the Action Gate, and the
// "what they saw" log with Verify and Tamper.
import { expect, test, type Page } from '@playwright/test';

const signIn = async (page: Page, user: string) => {
  await page.getByTestId(`user-${user}`).click();
  await expect(page.getByTestId('overhead')).toBeVisible();
};
const closeDialog = async (page: Page) => {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
};
const refund = async (page: Page, invoice: string, amount: string) => {
  await page.getByRole('row', { name: new RegExp(invoice) }).getByRole('button', { name: 'Refund' }).click();
  await page.getByLabel('Amount (USD)').fill(amount);
  await page.getByRole('button', { name: 'Confirm refund' }).click();
};

test.beforeEach(async ({ page, request }) => {
  await request.post('http://127.0.0.1:4000/demo/reset');
  // The reset rewrites the flag file; wait until flagd has read it, so no test starts on the last one's flags.
  await expect.poll(async () => JSON.stringify(await (await request.get('http://127.0.0.1:4000/demo/flags/effective?tenant=orbitly')).json()), { timeout: 20_000 })
    .toBe(JSON.stringify({ credits_panel: true, refunds_v2: true }));
  await page.goto('/');
  await page.getByTestId('tenant-orbitly').click();
});

test('the same request renders differently per role, and the Action Gate re-checks every click', async ({ page }) => {
  // Viewer: contact redacted, card hidden, no Refund.
  await signIn(page, 'vera@orbitly');
  await expect(page.getByTitle('Masked for your role').first()).toBeVisible();
  await expect(page.getByText('Hidden for your role: Card, Internal note.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refund' })).toHaveCount(0);

  // Support: a small refund runs, a big one goes to approval.
  await signIn(page, 'sam@orbitly');
  await expect(page.getByText('dana@acme-corp.example').first()).toBeVisible();
  await refund(page, 'ORB-1002', '20');
  await expect(page.getByText('Done')).toBeVisible();
  await closeDialog(page);
  await refund(page, 'ORB-1001', '740');
  await expect(page.getByText('Sent for approval')).toBeVisible();
  await closeDialog(page);

  // A prompt-injected agent replays the last action and raises an amount.
  await page.getByRole('button', { name: 'Replay the last action' }).click();
  await expect(page.getByTestId('attack-outcome')).toContainText('capability:replayed');
  await page.getByRole('button', { name: 'Raise the amount' }).click();
  await expect(page.getByTestId('attack-outcome')).toContainText('over-refundable');

  // Role downgraded mid-session: the still-rendered button is refused on the server.
  await page.getByTestId('role-viewer').click();
  await refund(page, 'ORB-1002', '5');
  await expect(page.getByRole('dialog').getByText('permission:refunds:create')).toBeVisible();
  await closeDialog(page);
  await page.getByTestId('role-support').click();

  // The Finance Manager approves Support's $740.
  await signIn(page, 'fiona@orbitly');
  await page.getByTestId('approve').first().click();
  await expect(page.getByTestId('attack-outcome')).toContainText('Approved and executed');
});

test('the audit log verifies, and shows where it breaks after tampering', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await page.getByTestId('render').click();
  await page.getByTestId('verify').click();
  await expect(page.getByTestId('chain-status')).toContainText('verified');
  await page.getByTestId('tamper').click();
  await expect(page.getByTestId('chain-status')).toContainText('tampered');
});

test('Kestrel Labs has refunds off, so no Refund button', async ({ page }) => {
  await page.getByTestId('tenant-kestrel').click();
  await signIn(page, 'kai@kestrel');
  await expect(page.getByText(/Refund is not available/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refund' })).toHaveCount(0);
});

test('a manifest change is proposed by one admin, refused to its author, applied on a second admin\'s approval, and can be rolled back', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await expect(page.getByText('Hidden for your role: Card, Internal note.')).toBeVisible();

  await page.getByRole('tab', { name: 'Manifest' }).click();
  await page.getByTestId('cell-invoices-card_last4-support').click();
  await expect(page.getByTestId('manifest-status')).toHaveText('1 change');
  await expect(page.getByTestId('manifest-changes')).toContainText('widgets.invoices.fields.card_last4.show.roles');
  await page.getByTestId('manifest-note').fill('Support matches disputes by card.');
  await page.getByTestId('manifest-apply').click();
  await expect(page.getByTestId('manifest-result')).toContainText('Nothing changes until a second admin approves it');
  await expect(page.getByTestId('proposal-0')).toContainText('Support matches disputes by card.');

  await page.getByTestId('approve-as-ada').click();
  await expect(page.getByTestId('governance-result')).toContainText('Someone else has to approve a change you proposed.');
  await page.getByTestId('approve-as-lin').click();
  await expect(page.getByTestId('governance-result')).toContainText('Approved by Lin');

  await page.getByRole('tab', { name: 'Harness' }).click();
  await expect(page.getByText('Hidden for your role: Internal note.')).toBeVisible();
  await expect(page.getByRole('cell', { name: '4242' }).first()).toBeVisible();
  await expect(page.getByTestId('audit')).toContainText('manifest.update');

  await page.getByRole('tab', { name: 'Manifest' }).click();
  await page.getByTestId('restore-1').click();
  await expect(page.getByTestId('governance-result')).toContainText('restored by Lin');
  await page.getByRole('tab', { name: 'Harness' }).click();
  await expect(page.getByText('Hidden for your role: Card, Internal note.')).toBeVisible();
});

test('the manifest editor refuses an invalid manifest before it reaches the proxy', async ({ page }) => {
  await page.getByRole('tab', { name: 'Manifest' }).click();
  const yaml = page.getByTestId('manifest-yaml');
  await yaml.fill((await yaml.inputValue()).replace('otherwise: mask', 'otherwise: blur'));
  await expect(page.getByTestId('manifest-status')).toHaveText('invalid');
  await expect(page.getByTestId('manifest-problems')).toContainText('widgets.invoices.fields.contact_email.otherwise');
  await expect(page.getByTestId('manifest-apply')).toBeDisabled();
});

test('the MCP host tab renders the widget app inside the console, on the widget being shown', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await page.getByRole('tab', { name: 'In an MCP host' }).click();
  const host = page.frameLocator('iframe[title="Reference MCP Apps host"]');
  await expect(host.getByText(/Connected as Sam/)).toBeVisible();
  await expect(host.locator('#tool')).toHaveValue('invoices');
  await host.getByRole('button', { name: 'Send' }).click();
  const app = host.frameLocator('[data-testid="app-frame"]').frameLocator('iframe');
  await expect(app.getByText('ORB-1001')).toBeVisible();
});

test('a direct backend call is refused cleanly, and the next attack gets a fresh capability', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await page.getByRole('button', { name: 'Call the backend directly' }).click();
  await expect(page.getByTestId('attack-outcome')).toContainText('capability:missing');
  await page.getByRole('button', { name: 'Raise the amount' }).click();
  await expect(page.getByTestId('attack-outcome')).toContainText('over-refundable');
  await page.getByRole('button', { name: 'Swap the invoice' }).click();
  await expect(page.getByTestId('attack-outcome')).not.toContainText('capability:replayed');
  await expect(page.getByTestId('attack-history')).toContainText('capability:missing');
});

test('a flag change shows progress until the proxy reads it, then the Refund button is gone', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await expect(page.getByRole('button', { name: 'Refund' }).first()).toBeVisible();
  await page.getByTestId('flag-refunds_v2').click();
  await expect(page.getByTestId('flag-pending-refunds_v2')).toBeVisible();
  await expect(page.getByTestId('flag-pending-refunds_v2')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Refund' })).toHaveCount(0);
});

test('a tampered entry is marked as tampered, not denied, and the guided tour walks the five moments', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await page.getByTestId('tamper').click();
  await expect(page.getByTestId('tampered-entry')).toHaveText('tampered');

  await page.getByTestId('tour-start').click();
  await expect(page.getByTestId('tour-step')).toHaveText('1 / 5');
  await expect(page.getByTitle('Masked for your role').first()).toBeVisible();
  for (let i = 2; i <= 5; i++) {
    await page.getByTestId('tour-next').click();
    await expect(page.getByTestId('tour-step')).toHaveText(`${String(i)} / 5`);
  }
  await page.getByTestId('tour-done').click();
  await expect(page.getByTestId('tour')).toHaveCount(0);
});

test('the manifest editor shows the backend contract, and what would fail CI', async ({ page }) => {
  await page.getByRole('tab', { name: 'Manifest' }).click();
  await expect(page.getByTestId('manifest-contract')).toContainText('in sync');
  const yaml = page.getByTestId('manifest-yaml');
  await yaml.fill((await yaml.inputValue()).replace('    withheld: [refunded]\n', ''));
  await expect(page.getByTestId('manifest-contract')).toContainText('listInvoices returns refunded, which the manifest neither maps nor withholds');
});

test('with changes pushed, a role taken away removes the Refund button from the open screen by itself', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await expect(page.getByRole('button', { name: 'Refund' }).first()).toBeVisible();
  await page.getByTestId('live-switch').click();
  await page.getByTestId('role-viewer').click();
  await expect(page.getByTestId('live-note')).toContainText('policy');
  await expect(page.getByRole('button', { name: 'Refund' })).toHaveCount(0);
});

test('an open widget inside the MCP host follows a flag flip without a click', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await page.getByRole('tab', { name: 'In an MCP host' }).click();
  const host = page.frameLocator('iframe[title="Reference MCP Apps host"]');
  await expect(host.getByText(/Connected as Sam/)).toBeVisible();
  await host.getByRole('button', { name: 'Send' }).click();
  const app = host.frameLocator('[data-testid="app-frame"]').frameLocator('iframe');
  await expect(app.getByRole('button', { name: 'Refund' }).first()).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('flag-refunds_v2').click();
  await expect(app.getByTestId('live-update')).toBeVisible({ timeout: 30_000 });
  await expect(app.getByRole('button', { name: 'Refund' })).toHaveCount(0);
});

test('the same widget embedded in the company\'s own app, through the SDK, follows a role taken away', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await page.getByRole('tab', { name: "In the company's own app" }).click();
  const desk = page.frameLocator('iframe[title="The company\'s own support desk"]');
  await expect(desk.getByTestId('desk-user')).toContainText('sam@orbitly');
  await expect(desk.getByTestId('desk-invoices').getByRole('button', { name: 'Refund' }).first()).toBeVisible();
  // The credits panel, with its own action, comes from the same manifest.
  await expect(desk.getByTestId('desk-credits').getByRole('button', { name: 'Issue credit' })).toBeVisible();
  await page.getByTestId('role-viewer').click();
  await expect(desk.getByTestId('desk-invoices').getByRole('button', { name: 'Refund' })).toHaveCount(0, { timeout: 15_000 });
});

test('the credits widget has its own action: Support issues a small credit, a big one waits for the Finance Manager', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await page.getByRole('button', { name: 'Account credits' }).click();
  await expect(page.getByRole('cell', { name: '$300.00' })).toBeVisible();
  const issue = async (amount: string, reason: string) => {
    await page.getByRole('button', { name: 'Issue credit' }).click();
    await page.getByLabel('Amount (USD)').fill(amount);
    await page.getByLabel('Reason').fill(reason);
    await page.getByRole('button', { name: 'Confirm issue credit' }).click();
  };
  await issue('40', 'Downtime on Dec 19');
  await expect(page.getByText('Done')).toBeVisible();
  await closeDialog(page);
  await expect(page.getByRole('cell', { name: '$340.00' })).toBeVisible();
  await issue('250', 'Charged twice in November');
  await expect(page.getByText('Sent for approval')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText("Credits over $100 need a finance manager's approval.");
  await closeDialog(page);

  await signIn(page, 'fiona@orbitly');
  await page.getByRole('button', { name: 'Account credits' }).click();
  await page.getByTestId('approve').first().click();
  await expect(page.getByTestId('attack-outcome')).toContainText('Approved and executed');
  await expect(page.getByRole('cell', { name: '$590.00' })).toBeVisible();
});

test('the admin console tab: a finance manager reads her tenant only, a support agent gets nothing', async ({ page }) => {
  await signIn(page, 'sam@orbitly');
  await page.getByRole('tab', { name: 'Admin console' }).click();
  await expect(page.getByTestId('admin-who')).toContainText('fiona@orbitly');
  await expect(page.getByTestId('admin-chain')).toContainText('chain verified');
  await expect(page.getByTestId('admin-audit').getByRole('row').filter({ hasText: 'sam@orbitly' }).first()).toBeVisible();
  await page.getByTestId('demo-admin').selectOption('ada@cordon-ops');
  await expect(page.getByTestId('admin-tenant')).toBeVisible();
  await page.getByTestId('demo-admin').selectOption('sam@orbitly');
  await expect(page.getByTestId('admin-error')).toContainText('no Cordon admin permissions');
});
