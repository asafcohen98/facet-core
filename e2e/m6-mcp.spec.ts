import { expect, test, type APIRequestContext, type FrameLocator, type Page } from '@playwright/test';

/**
 * M6 demo moment: Facet's elements inside an AI assistant. In a reference MCP Apps host (no model: the
 * test plays the assistant's tool call), "show critical alerts by host" renders Halvard's own Carbon
 * AlertFeed in the conversation, filtered to critical alerts, through the MCP Apps sandbox. Then Ana asks
 * to isolate a device from the Hosts element in the chat: the request waits for approval and appears in
 * Acme Bank's hash-chained audit log, marked as coming from the assistant (surface mcp). Sam, the SOC lead,
 * rejects it from his own assistant, which leaves the demo data as it was.
 */
const HOST = 'http://127.0.0.1:5177';
const GATEWAY = 'http://127.0.0.1:4000';
const VENDOR_KEY = 'fct_sk_demo_halvard_local_only';
const ACME = 'aceb0000-0000-4000-8000-000000000001';
const SHOTS = 'docs/shots';
// A device no other spec touches.
const DEVICE = 'acme-mac-0011';

test.describe.configure({ mode: 'serial' });

interface AuditEntry {
  seq: number;
  action: string;
  decision: string;
  actor: { id: string; role?: string };
  target: { operationId?: string; pathParams?: Record<string, string>; approvalId?: string };
  details?: { surface?: string };
}

/** A session that may read the audit log, straight from the vendor key (as the vendor backend would). */
async function auditor(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${GATEWAY}/v1/sessions`, {
    headers: { authorization: `Bearer ${VENDOR_KEY}` },
    data: { tenantId: ACME, user: { id: 'm6-e2e-auditor', role: 'auditor' }, elements: ['facet.audit', 'halvard.hosts'], surface: 'web' },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { token: string }).token;
}

async function auditLog(request: APIRequestContext, token: string): Promise<AuditEntry[]> {
  const all: AuditEntry[] = [];
  for (;;) {
    const res = await request.get(`${GATEWAY}/v1/audit?after=${String(all.at(-1)?.seq ?? 0)}&limit=500`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status()).toBe(200);
    const page = ((await res.json()) as { entries: AuditEntry[] }).entries;
    all.push(...page);
    if (page.length < 500) return all;
  }
}

async function device(request: APIRequestContext, token: string): Promise<{ id: string; status: string }> {
  const res = await request.get(`${GATEWAY}/v1/upstreams/halvard/hosts?limit=200`, { headers: { authorization: `Bearer ${token}` } });
  const host = ((await res.json()) as { data: Array<{ id: string; hostname: string; status: string }> }).data.find((h) => h.hostname === DEVICE);
  if (host === undefined) throw new Error(`${DEVICE} is not in the demo data`);
  return host;
}

async function openHost(page: Page, as: 'analyst' | 'soc-lead'): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
  });
  await page.goto(`${HOST}/?as=${as}`);
  await expect(page.locator('body')).toHaveAttribute('data-connected', as);
  return problems;
}

/** Plays the assistant: the person's words, and the tool call a model would make for them. */
async function ask(page: Page, say: string, tool: string, args: Record<string, unknown> = {}): Promise<FrameLocator> {
  const before = await page.getByTestId('app-frame').count();
  await page.locator('#say').fill(say);
  await page.getByTestId('tool').selectOption(tool);
  await page.locator('#args').fill(JSON.stringify(args));
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('app-frame')).toHaveCount(before + 1);
  return page.frameLocator(`[data-testid="app-frame"] >> nth=${String(before)}`).frameLocator('iframe');
}

test('"show critical alerts by host" renders the vendor\'s Carbon AlertFeed inside the chat', async ({ page }) => {
  const browserToGateway: string[] = [];
  page.on('request', (r) => {
    if (/127\.0\.0\.1:(4000|4200)/.test(r.url())) browserToGateway.push(r.url());
  });
  const problems = await openHost(page, 'analyst');

  // The model is offered one tool per element allowed in assistants: never the app-only gateway tool,
  // and never People (its manifest keeps personal data out of AI assistants).
  const offered = await page.getByTestId('tool').locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  expect(offered.sort()).toEqual(['facet_approvals', 'halvard_alerts', 'halvard_hosts', 'halvard_vulnerabilities']);

  const app = await ask(page, 'show critical alerts by host', 'halvard_alerts', { severity: 'critical' });

  // What the model gets back: the decision and the filter, no record text (principle 5).
  const said = page.getByTestId('tool-result').last();
  await expect(said).toHaveText('Showing the Alerts element to the person (filters: severity = critical). The records are shown in the element only and are not part of this result.');

  // What the person sees: Halvard's own component (Carbon), every alert critical, each with its host.
  const feed = app.locator('section.hv-alert-feed');
  await expect(feed).toBeVisible();
  await expect(feed.locator('[class*="cds--tag"]').first()).toBeVisible();
  const levels = await feed.getByText(/^Sev \d$/).allInnerTexts();
  expect(levels.length).toBeGreaterThan(3);
  expect(new Set(levels)).toEqual(new Set(['Sev 1']));
  await expect(feed.getByText(/^acme-[a-z]+-\d+$/).first()).toBeVisible();

  // The app runs closed: its own CSP allows no network, and the browser never talks to the gateway or the
  // vendor API (every call goes through the host to the MCP server, which holds the session).
  const outer = page.frames().find((f) => f.url().startsWith('http://127.0.0.1:5178/'));
  const inner = outer?.childFrames()[0];
  expect(inner).toBeDefined();
  const csp = await inner!.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
  expect(csp).toContain("connect-src 'none'");
  expect(csp).toContain("default-src 'none'");
  expect(await inner!.evaluate(() => window.origin)).toBe('null');
  expect(browserToGateway).toEqual([]);
  expect(problems).toEqual([]);

  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.screenshot({ path: `${SHOTS}/m6-alerts-in-chat.png` });
});

test('an isolate request from the chat waits for approval and lands in the same audit log', async ({ browser, request }) => {
  const token = await auditor(request);
  const target = await device(request, token);
  expect(target.status).toBe('online');

  // Ana asks for the Hosts element and contains the device from inside the conversation.
  const ana = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const anaProblems = await openHost(ana, 'analyst');
  const hosts = await ask(ana, `isolate ${DEVICE}, it is beaconing`, 'halvard_hosts');
  const row = hosts.locator('tbody tr', { has: hosts.locator('td', { hasText: new RegExp(`^${DEVICE}$`) }) });
  await row.scrollIntoViewIfNeeded();
  await row.getByRole('button', { name: 'Contain' }).click();
  const dialog = hosts.getByRole('dialog');
  // Labels and consequences come from the spec and the approved manifest.
  await expect(dialog.getByRole('heading')).toHaveText(`Isolate host: ${DEVICE}`);
  await expect(dialog).toContainText('All inbound and outbound traffic is blocked except the connection to the Halvard cloud.');
  await dialog.locator('textarea').first().fill('Beaconing to a known C2 domain (M6 check)');
  await dialog.getByRole('button', { name: 'Isolate host' }).click();
  await expect(hosts.locator('[data-facet-notice="warn"]')).toContainText(`Isolate host (${DEVICE}): sent for approval`);
  await ana.screenshot({ path: `${SHOTS}/m6-isolate-pending.png` });

  // The same hash-chained audit log as every other surface: requested by Ana, pending, from the assistant.
  const log = await auditLog(request, token);
  const entry = log.filter((e) => e.action === 'action.requested' && e.target.operationId === 'isolateHost' && e.target.pathParams?.id === target.id).at(-1);
  expect(entry).toMatchObject({ decision: 'approval', actor: { id: 'ana.analyst', role: 'analyst' }, details: { surface: 'mcp' } });
  const approvalId = entry!.target.approvalId!;
  const verify = await request.get(`${GATEWAY}/v1/audit/verify`, { headers: { authorization: `Bearer ${token}` } });
  expect(((await verify.json()) as { ok: boolean }).ok).toBe(true);
  // Nothing ran upstream.
  expect((await device(request, token)).status).toBe('online');

  // Sam sees it in the approvals element of his own assistant, and rejects it.
  const sam = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const samProblems = await openHost(sam, 'soc-lead');
  const approvals = await ask(sam, 'anything waiting for me?', 'facet_approvals');
  const card = approvals.locator(`[data-approval-id="${approvalId}"]`);
  await expect(card).toHaveAttribute('data-status', 'pending');
  await expect(card).toContainText('ana.analyst');
  await card.scrollIntoViewIfNeeded();
  await sam.screenshot({ path: `${SHOTS}/m6-approvals-in-chat.png` });
  await card.getByRole('button', { name: 'Reject' }).click();
  await expect(card).toHaveAttribute('data-status', 'rejected');

  const after = await auditLog(request, token);
  expect(after.some((e) => e.action === 'approval.rejected' && e.target.approvalId === approvalId)).toBe(true);
  expect((await device(request, token)).status).toBe('online');
  expect([...anaProblems, ...samProblems]).toEqual([]);
});
