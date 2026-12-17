import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * M3 demo moment: an analyst asks to isolate a host, the request waits for a SOC lead, the SOC lead
 * approves it, only then does the gateway call the vendor API, and the tenant's hash-chained audit log
 * verifies. A forged token and a blocked action are refused.
 */
const STUDIO = 'http://127.0.0.1:5173';
const GATEWAY = 'http://127.0.0.1:4000';
const HALVARD = 'http://127.0.0.1:4200';

type Persona = 'analyst' | 'soc-lead';

/** A session from the dev vendor backend, as the gallery gets it. */
async function session(request: APIRequestContext, as: Persona): Promise<string> {
  const res = await request.post(`${STUDIO}/api/facet-session`, { data: { as } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

interface Host { id: string; hostname: string; status: string }

async function hostsVia(request: APIRequestContext, token: string): Promise<Host[]> {
  const res = await request.get(`${GATEWAY}/v1/upstreams/halvard/hosts?limit=200`, { headers: { authorization: `Bearer ${token}` } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: Host[] }).data;
}

async function open(page: Page, as: Persona) {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto(`${STUDIO}/gallery?as=${as}`);
  await expect(page.getByTestId('gallery')).toHaveAttribute('data-persona', as);
  await expect(page.locator('[data-facet-element="table"][data-resource="hosts"]')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

let target: Host | undefined;

test('isolate: requested → pending → approved → executed, and the audit chain verifies', async ({ page, request }) => {
  const analystToken = await session(request, 'analyst');
  target = (await hostsVia(request, analystToken)).find((h) => h.status === 'online');
  if (target === undefined) throw new Error('no online host to isolate');
  const host = target;

  const upstreamFromBrowser: string[] = [];
  page.on('request', (r) => { if (r.url().startsWith(HALVARD)) upstreamFromBrowser.push(r.url()); });

  // 1. The analyst requests isolation. The button says what the spec says and needs approval.
  await open(page, 'analyst');
  const row = page.locator(`[data-resource="hosts"] [data-row-id="${host.id}"]`);
  await row.scrollIntoViewIfNeeded();
  await row.click();
  const detail = page.locator('[data-facet-element="detail"][data-resource="hosts"]');
  await expect(detail).toContainText(host.hostname);
  const isolate = detail.locator('[data-operation="isolateHost"]');
  await expect(isolate).toHaveAttribute('data-state', 'approval');
  await isolate.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(host.hostname);
  const [requested] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${GATEWAY}/v1/actions` && r.request().method() === 'POST'),
    dialog.getByRole('button', { name: 'Request approval' }).click(),
  ]);
  expect(requested.status()).toBe(202);
  const approvalId = ((await requested.json()) as { approval: { id: string } }).approval.id;

  // 2. Pending: nothing has changed upstream, and the analyst cannot approve their own request.
  await expect(page.getByTestId('action-notice')).toContainText(`Approval requested: Isolate host on ${host.hostname}`);
  const card = page.locator(`[data-approval-id="${approvalId}"]`);
  await expect(card).toHaveAttribute('data-status', 'pending');
  await expect(card).toContainText('Waiting for an approver');
  await expect(card.getByRole('button', { name: 'Approve and run' })).toHaveCount(0);
  expect((await hostsVia(request, analystToken)).find((h) => h.id === host.id)?.status).toBe('online');
  await page.getByTestId('approvals').screenshot({ path: 'docs/shots/m3-pending.png' });
  // The analyst's role may not read the audit log.
  await expect(page.getByTestId('audit')).toContainText('may not read the audit log');

  // 3. The SOC lead approves; the gateway signs the approval and only then calls the vendor API.
  await page.getByTestId('persona-switch').getByText('SOC lead (Sam)').click();
  await expect(page.getByTestId('gallery')).toHaveAttribute('data-persona', 'soc-lead');
  await expect(card).toHaveAttribute('data-status', 'pending');
  await card.getByRole('button', { name: 'Approve and run' }).click();

  // 4. Executed: the approval is done and the host is isolated in the vendor's system.
  await expect(card).toHaveAttribute('data-status', 'executed');
  await expect(page.getByTestId('action-notice')).toContainText(`Approved and done: Isolate host on ${host.hostname}`);
  expect((await hostsVia(request, analystToken)).find((h) => h.id === host.id)?.status).toBe('isolated');
  await row.scrollIntoViewIfNeeded();
  await expect(row).toContainText('isolated');

  // 5. The audit chain verifies and records each step with the rule that decided it.
  const audit = page.getByTestId('audit');
  await expect(audit.locator('[data-chain="verified"]')).toBeVisible();
  for (const action of ['action.requested', 'approval.approved', 'action.executed']) {
    await expect(audit.locator(`[data-action="${action}"]`).first()).toBeVisible();
  }
  await page.getByTestId('approvals').scrollIntoViewIfNeeded();
  await page.locator('[data-testid="approvals"]').locator('xpath=..').screenshot({ path: 'docs/shots/m3-approved-audit.png' });

  const sam = await session(request, 'soc-lead');
  const verify = await request.get(`${GATEWAY}/v1/audit/verify`, { headers: { authorization: `Bearer ${sam}` } });
  expect(await verify.json()).toMatchObject({ ok: true });

  // The browser never talked to the vendor API.
  expect(upstreamFromBrowser).toEqual([]);
});

test('a forged token is rejected', async ({ request }) => {
  const real = await session(request, 'soc-lead');
  const [h, p] = real.split('.');
  const claims = JSON.parse(Buffer.from(p ?? '', 'base64url').toString()) as Record<string, unknown>;
  // Same header, elevated claims, signature from the original token: the signature no longer matches.
  const forgedClaims = Buffer.from(JSON.stringify({ ...claims, rol: 'soc-lead', tid: 'b0ea0000-0000-4000-8000-000000000002' })).toString('base64url');
  const forged = [`${h ?? ''}.${forgedClaims}.${real.split('.')[2] ?? ''}`, `${h ?? ''}.${forgedClaims}.`, 'not-a-jwt'];
  for (const token of forged) {
    const res = await request.post(`${GATEWAY}/v1/actions`, {
      headers: { authorization: `Bearer ${token}` },
      data: { upstream: 'halvard', operationId: 'isolateHost', params: { id: target?.id ?? 'hst_1' } },
    });
    expect(res.status(), token.slice(0, 20)).toBe(401);
  }
  // The vendor's own API key is not an element session either.
  const vendorKey = await request.get(`${GATEWAY}/v1/upstreams/halvard/hosts`, { headers: { authorization: 'Bearer fct_sk_demo_halvard_local_only' } });
  expect(vendorKey.status()).toBe(401);
});

test('a blocked action is rejected, in the UI and at the gateway', async ({ page, request }) => {
  await open(page, 'analyst');
  // Policy: only a SOC lead may revoke sessions. The button is disabled with the reason.
  const revoke = page.locator('[data-facet-element="detail"][data-resource="users"] [data-operation="revokeUserSessions"]');
  await revoke.scrollIntoViewIfNeeded();
  await expect(revoke).toHaveAttribute('data-state', 'block');
  await expect(revoke).toBeDisabled();
  // The reason comes from the gateway's decision (policy.yaml), shown on hover.
  await page.getByLabel('Revoke sessions: not available').hover();
  await expect(page.getByRole('tooltip')).toHaveText('Only soc-lead may run this action.');
  await page.waitForTimeout(300); // tooltip transition
  const box = await page.locator('[data-facet-element="detail"][data-resource="users"]').boundingBox();
  if (box !== null) await page.screenshot({ path: 'docs/shots/m3-blocked.png', clip: { x: Math.max(0, box.x - 40), y: box.y, width: box.width + 40, height: box.height } });

  // Calling the gateway directly does not get around it.
  const token = await session(request, 'analyst');
  const res = await request.post(`${GATEWAY}/v1/actions`, {
    headers: { authorization: `Bearer ${token}` },
    data: { upstream: 'halvard', operationId: 'revokeUserSessions', params: { id: 'usr_1' } },
  });
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ error: 'blocked', decision: 'block', rule: 'manifest:halvard.users@1.0.0#action:revokeUserSessions:requesters' });

  // And the refusal is in the audit log with its rule.
  const sam = await session(request, 'soc-lead');
  const verdict = (await (await request.get(`${GATEWAY}/v1/audit/verify`, { headers: { authorization: `Bearer ${sam}` } })).json()) as { ok: boolean; count: number };
  expect(verdict.ok).toBe(true);
  const recent = (await (await request.get(`${GATEWAY}/v1/audit?after=${String(Math.max(0, verdict.count - 20))}&limit=20`, { headers: { authorization: `Bearer ${sam}` } })).json()) as { entries: { action: string; rule?: string; actor: { id: string } }[] };
  expect(recent.entries.some((e) => e.action === 'action.blocked' && e.rule === 'manifest:halvard.users@1.0.0#action:revokeUserSessions:requesters' && e.actor.id === 'ana.analyst')).toBe(true);
});

test.afterAll(async ({ request }) => {
  // Put the demo host back (release also needs approval), so repeated runs start from the same data.
  if (target === undefined) return;
  const ana = await session(request, 'analyst');
  const sam = await session(request, 'soc-lead');
  const asked = await request.post(`${GATEWAY}/v1/actions`, { headers: { authorization: `Bearer ${ana}` }, data: { upstream: 'halvard', operationId: 'releaseHost', params: { id: target.id } } });
  if (asked.status() !== 202) return;
  const id = ((await asked.json()) as { approval: { id: string } }).approval.id;
  await request.post(`${GATEWAY}/v1/approvals/${id}/approve`, { headers: { authorization: `Bearer ${sam}` }, data: {} });
});
