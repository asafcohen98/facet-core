import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * M3b demo moment: one element (Hosts) renders three different ways for three audiences, every
 * render decision is in the audit log with the rule that made it, and the Explain panel says exactly
 * what the vendor PM approved in the element's manifest.
 *
 *   Sam, SOC lead at Acme Bank (Enterprise): everything, export allowed.
 *   Max, MSSP partner working Acme's incidents: owners masked, tier-0 hosts removed, no export.
 *   Bea, SOC lead at Borealis Credit Union (Standard plan): 25 rows, containment is an Enterprise feature.
 */
const STUDIO = 'http://127.0.0.1:5173';
const GATEWAY = 'http://127.0.0.1:4000';
const SHOTS = resolve(import.meta.dirname, '../docs/shots');
const MANIFEST = JSON.parse(readFileSync(resolve(import.meta.dirname, '../config/manifests/halvard/hosts.json'), 'utf8')) as {
  purpose: string; businessContext: string; whenToUse: string[];
  actions: { operationId: string; label: string; purpose: string; blastRadius: string }[];
  fields: { path: string; classification: string }[];
  lifecycle: { version: string; approvedBy: string };
};
const ref = (rule: string) => `manifest:halvard.hosts@${MANIFEST.lifecycle.version}#${rule}`;
const MASK = '••••••';

type Persona = 'analyst' | 'soc-lead' | 'partner' | 'standard-lead';
interface AuditRow { seq: number; action: string; decision: string; rule: string; actor: { id: string }; target: { element?: string }; details?: Record<string, unknown> }
interface Host { id: string; hostname: string; owner: string; tags: string[] }

async function session(request: APIRequestContext, as: Persona): Promise<string> {
  const res = await request.post(`${STUDIO}/api/facet-session`, { data: { as } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

async function auditVia(request: APIRequestContext, token: string): Promise<AuditRow[]> {
  const verify = (await (await request.get(`${GATEWAY}/v1/audit/verify`, { headers: { authorization: `Bearer ${token}` } })).json()) as { ok: boolean; count: number };
  expect(verify.ok).toBe(true);
  const res = await request.get(`${GATEWAY}/v1/audit?after=${String(Math.max(0, verify.count - 500))}&limit=500`, { headers: { authorization: `Bearer ${token}` } });
  return ((await res.json()) as { entries: AuditRow[] }).entries;
}

async function open(page: Page, as: Persona) {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto(`${STUDIO}/gallery?as=${as}`);
  await expect(page.getByTestId('gallery')).toHaveAttribute('data-persona', as);
  const hosts = page.getByTestId('resource-hosts');
  await expect(hosts.locator('[data-facet-element="resource"]')).toBeVisible();
  return hosts;
}

test.describe.configure({ mode: 'serial' });

let tier0: Host[] = [];

test('one element, three audiences, three renders', async ({ page, request }) => {
  const sam = await session(request, 'soc-lead');
  // Ground truth for the comparison, read as Sam (who may see everything).
  const all = ((await (await request.get(`${GATEWAY}/v1/upstreams/halvard/hosts?limit=200`, { headers: { authorization: `Bearer ${sam}` } })).json()) as { data: Host[] }).data;
  tier0 = all.filter((h) => h.tags.includes('tier-0'));
  expect(tier0.length).toBeGreaterThan(0);

  // Sam: the full view.
  let hosts = await open(page, 'soc-lead');
  const element = hosts.locator('[data-facet-element="resource"]');
  await expect(element).toHaveAttribute('data-decision', 'allow');
  await expect(hosts.getByTestId('masked-badge')).toHaveCount(0);
  // The table is virtualised (off-screen rows are not in the DOM), so compare counts.
  await expect(hosts.getByTestId('rows-shown')).toHaveText(`${String(all.length)} shown`);
  await expect(hosts.locator('[data-facet-element="detail"]')).toContainText('@');
  await expect(hosts.getByTestId('export')).not.toHaveAttribute('aria-disabled', 'true');
  await expect(hosts.locator('[data-facet-element="detail"] [data-operation="isolateHost"]')).toHaveAttribute('data-state', 'approval');
  const download = page.waitForEvent('download');
  await hosts.getByTestId('export').click();
  const csv = readFileSync(await (await download).path(), 'utf8');
  expect(csv.split('\r\n')[0]).toContain('Hostname');
  await expect(page.getByTestId('action-notice')).toContainText('Exported');
  await hosts.screenshot({ path: `${SHOTS}/m3b-hosts-sam.png` });

  // Max: owners masked server-side, tier-0 hosts gone, no export, copying deterred.
  hosts = await open(page, 'partner');
  await expect(hosts.locator('[data-facet-element="resource"]')).toHaveAttribute('data-decision', 'mask');
  await expect(hosts.getByTestId('masked-badge')).toBeVisible();
  await expect(hosts.getByTestId('rows-shown')).toHaveText(`${String(all.length - tier0.length)} shown`);
  const detail = hosts.locator('[data-facet-element="detail"]');
  await expect(detail).toContainText(MASK);
  await expect(detail).not.toContainText('@');
  await expect(hosts.getByTestId('export')).toHaveAttribute('aria-disabled', 'true');
  await expect(hosts.locator('[data-facet-element="resource"]')).toHaveAttribute('data-copy', 'restricted');
  // The browser never received an owner, not even in the network response.
  const partnerHosts = (await (await request.get(`${GATEWAY}/v1/upstreams/halvard/hosts?limit=200`, { headers: { authorization: `Bearer ${await session(request, 'partner')}` } })).json()) as { data: Host[] };
  expect(partnerHosts.data.every((h) => h.owner === MASK)).toBe(true);
  expect(partnerHosts.data.some((h) => h.tags.includes('tier-0'))).toBe(false);
  await hosts.screenshot({ path: `${SHOTS}/m3b-hosts-max.png` });
  await hosts.getByTestId('masked-badge').hover();
  await expect(page.getByRole('tooltip')).toContainText('Masked for your role: Owner');

  // Bea: the Standard plan's row cap, and containment packaged as an Enterprise feature.
  hosts = await open(page, 'standard-lead');
  await expect(hosts.locator('[data-facet-element="resource"]')).toHaveAttribute('data-decision', 'allow');
  await expect(hosts.getByTestId('rows-shown')).toHaveText('25 shown (up to 25 on your plan)');
  const isolate = hosts.locator('[data-facet-element="detail"] [data-operation="isolateHost"]');
  await expect(isolate).toHaveAttribute('data-state', 'block');
  await expect(hosts.getByTestId('export')).toHaveAttribute('aria-disabled', 'true');
  await hosts.screenshot({ path: `${SHOTS}/m3b-hosts-bea.png` });
  await isolate.hover();
  await expect(page.getByRole('tooltip')).toContainText('Containing hosts from your own tools is part of the Enterprise plan.');
});

test('every decision is in the audit log with the rule that made it', async ({ page, request }) => {
  const acme = await auditVia(request, await session(request, 'soc-lead'));
  const renders = (actor: string) => acme.filter((e) => e.action === 'render' && e.target.element === 'halvard.hosts' && e.actor.id === actor);
  expect(renders('sam.soc-lead').at(-1)).toMatchObject({ decision: 'allow', rule: ref('render') });
  expect(renders('max.partner').at(-1)).toMatchObject({ decision: 'mask', rule: ref('partners-no-pii'), details: { masked: ['owner'] } });
  const maxRead = acme.filter((e) => e.action === 'read' && e.actor.id === 'max.partner' && e.target.element === 'halvard.hosts').at(-1);
  expect(maxRead).toMatchObject({ decision: 'mask', details: { rowsRemoved: tier0.length, masked: ['owner'] } });
  expect((maxRead?.details?.rules as string[])).toContain(ref('partners-no-tier-0'));
  expect(acme.some((e) => e.action === 'export' && e.decision === 'allow' && e.actor.id === 'sam.soc-lead' && e.rule === ref('enterprise-leads-export'))).toBe(true);

  // Borealis has its own log: Bea's decisions are there, and only there.
  const borealis = await auditVia(request, await session(request, 'standard-lead'));
  expect(borealis.filter((e) => e.action === 'render' && e.actor.id === 'bea.soc-lead' && e.target.element === 'halvard.hosts').at(-1)).toMatchObject({ decision: 'allow', details: { maxRows: 25 } });
  expect(borealis.filter((e) => e.action === 'read' && e.actor.id === 'bea.soc-lead' && e.target.element === 'halvard.hosts').at(-1)).toMatchObject({ rule: ref('standard-plan-rows') });
  expect(acme.some((e) => e.actor.id === 'bea.soc-lead')).toBe(false);

  // What a SOC lead sees in the gallery's audit panel. The panel shows the latest renders only, and other
  // tests render in parallel: render Max's view once more right before looking.
  const maxToken = await session(request, 'partner');
  const audit = page.getByTestId('audit');
  const masked = audit.locator('[data-action="render"]', { hasText: 'max.partner' }).filter({ hasText: 'halvard.hosts' }).first();
  // Other specs (M5's customer apps too) can push Max's render out of the panel between steps: retry the whole look.
  await expect(async () => {
    expect((await request.get(`${GATEWAY}/v1/elements/halvard.hosts`, { headers: { authorization: `Bearer ${maxToken}` } })).status()).toBe(200);
    await open(page, 'soc-lead');
    await audit.getByTestId('audit-filter').getByText('Renders').click();
    await expect(audit.locator('[data-action="render"]').first()).toBeVisible();
    await expect(masked).toContainText('mask', { timeout: 2000 });
    await expect(masked).toContainText(ref('partners-no-pii'), { timeout: 1000 });
  }).toPass({ timeout: 45_000 });
  await masked.scrollIntoViewIfNeeded();
  await expect(audit.locator('[data-chain="verified"]')).toBeVisible();
  await audit.screenshot({ path: `${SHOTS}/m3b-audit.png` });
});

test('the Explain panel matches the approved manifest', async ({ page }) => {
  const hosts = await open(page, 'partner');
  await hosts.getByTestId('explain-open').click();
  const panel = page.locator('[data-facet-explain="halvard.hosts"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-explain="purpose"]')).toHaveText(MANIFEST.purpose);
  await expect(panel.locator('[data-explain="business-context"]')).toHaveText(MANIFEST.businessContext);
  await expect(panel.locator('[data-explain="when-to-use"] li')).toHaveText(MANIFEST.whenToUse);
  for (const a of MANIFEST.actions) {
    const block = panel.locator(`[data-explain-action="${a.operationId}"]`);
    await expect(block.locator('[data-explain="label"]')).toHaveText(a.label);
    await expect(block.locator('[data-explain="action-purpose"]')).toHaveText(a.purpose);
    await expect(block.locator('[data-explain="blast-radius"]')).toHaveText(`Reach: ${a.blastRadius}`);
  }
  for (const f of MANIFEST.fields) await expect(panel.locator(`[data-field="${f.path}"]`)).toHaveAttribute('data-classification', f.classification);
  await expect(panel.locator('[data-field="owner"]')).toHaveAttribute('data-treatment', 'masked');
  await expect(panel.locator('[data-explain="lifecycle"]')).toContainText(`Approved by ${MANIFEST.lifecycle.approvedBy}`);
  await page.getByTestId('explain-panel').locator('.mantine-Drawer-content').screenshot({ path: `${SHOTS}/m3b-explain.png` });
});

test('an element restricted from AI assistants refuses to render there', async ({ request }) => {
  // The vendor backend asks for an MCP-surface session, as the MCP server will in M6.
  const minted = await request.post(`${GATEWAY}/v1/sessions`, {
    headers: { authorization: 'Bearer fct_sk_demo_halvard_local_only' },
    data: { tenantId: 'aceb0000-0000-4000-8000-000000000001', user: { id: 'sam.soc-lead', role: 'soc-lead' }, elements: ['halvard.users'], surface: 'mcp' },
  });
  const token = ((await minted.json()) as { token: string }).token;
  const decision = await request.get(`${GATEWAY}/v1/elements/halvard.users`, { headers: { authorization: `Bearer ${token}` } });
  expect(await decision.json()).toMatchObject({ decision: 'deny', rule: 'manifest:halvard.users@1.0.0#no-ai-assistants' });
  const read = await request.get(`${GATEWAY}/v1/upstreams/halvard/users`, { headers: { authorization: `Bearer ${token}` } });
  expect(read.status()).toBe(403);
  expect(await read.text()).not.toContain('acmebank.example');
});
