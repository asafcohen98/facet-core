// Checks that a company's MCP App fits inside an AI agent: `pnpm --filter @facet/mcp-apps fit-check <page.html>
// --payload <sample.json> [--out dir]`. It opens the page in a stand-in host at desktop and phone widths, in
// light and dark, before and after pressing its first button, and writes report.md, report.json and one
// screenshot per frame. It exits with 1 when something would break the page inside an agent.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, type Frame, type Page } from '@playwright/test';
import { build, type Rolldown } from 'vite';
import { FIT_PROFILES, MEASURE_SCRIPT, checkPageFile, fitReport, judgeFit, withHostCsp, type FitFinding, type FitMeasure, type FitProfile } from '../src/fit-check';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const { values, positionals } = parseArgs({ allowPositionals: true, options: { payload: { type: 'string' }, out: { type: 'string', default: 'fit-report' }, title: { type: 'string' } } });
const target = positionals[0];
if (target === undefined || values.payload === undefined) {
  process.stderr.write('usage: fit-check <page.html> --payload <sample-payload.json> [--out dir] [--title name]\n');
  process.exit(2);
}
const appHtml = readFileSync(resolve(target), 'utf8');
const payload: unknown = JSON.parse(readFileSync(resolve(values.payload), 'utf8'));
const out = resolve(values.out);
mkdirSync(out, { recursive: true });

// The stand-in host, bundled into one page.
const built = await build({
  configFile: false,
  logLevel: 'warn',
  root: here('../fit'),
  build: { write: false, minify: false, target: 'es2022', modulePreload: false, rollupOptions: { input: here('../fit/host.ts'), output: { format: 'es', codeSplitting: false, entryFileNames: 'host.js' } } },
});
let hostJs = '';
for (const o of (Array.isArray(built) ? built : [built]) as Rolldown.RolldownOutput[]) for (const item of o.output) if (item.type === 'chunk') hostJs += item.code;
const hostTemplate = readFileSync(here('../fit/index.html'), 'utf8');
const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const hostPage = (p: FitProfile) => hostTemplate
  .replace('<!--fit-config-->', () => `<script>window.__FIT__ = ${json({ width: p.width, theme: p.theme, platform: p.platform, touch: p.touch, maxHeight: p.maxHeight, appHtml: withHostCsp(appHtml), payload })};</script>`)
  .replace('<!--fit-host-script-->', () => `<script type="module">${hostJs.replace(/<\/(script)/gi, '<\\/$1')}</script>`);

const findings: FitFinding[] = [...checkPageFile(appHtml)];
const shots: { label: string; file: string }[] = [];
const browser = await chromium.launch();

async function appFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 50; i += 1) {
    const f = page.frames().find((fr) => fr !== page.mainFrame());
    if (f !== undefined) return f;
    await page.waitForTimeout(100);
  }
  throw new Error('the frame never appeared');
}

for (const profile of FIT_PROFILES) {
  const context = await browser.newContext({ viewport: { width: profile.width, height: 900 }, hasTouch: profile.touch, isMobile: false, colorScheme: profile.theme });
  const page = await context.newPage();
  const blocked: string[] = [];
  const errors: string[] = [];
  page.on('console', (msg) => {
    const t = msg.text();
    if (/Content Security Policy/i.test(t)) blocked.push(t.slice(0, 200));
    else if (msg.type() === 'error') errors.push(t.slice(0, 200));
  });
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  await page.setContent(hostPage(profile), { waitUntil: 'load' });
  const frame = await appFrame(page);
  // Let the page connect, ask for its data and settle.
  await page.waitForFunction(() => (window as unknown as { __FIT_STATE__?: { toolCalls: string[] } }).__FIT_STATE__?.toolCalls.includes('facet_payload') === true, undefined, { timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(800);
  const run = async () => ({ ...(await page.evaluate(() => {
    const st = (window as unknown as { __FIT_STATE__: { toolCalls: string[]; withoutView: string[] } }).__FIT_STATE__;
    return { toolCalls: st.toolCalls, withoutView: st.withoutView };
  })), blocked: [...blocked], errors: [...errors] });
  const shoot = async (state: string) => {
    const file = `${profile.id}-${state}.png`;
    await page.locator('iframe[data-fit=app]').screenshot({ path: join(out, file) });
    shots.push({ label: `${profile.label}, ${state}`, file });
  };

  const shown = (await frame.evaluate(MEASURE_SCRIPT)) as FitMeasure;
  findings.push(...judgeFit(profile, `${profile.label}, shown`, shown, await run()));
  await shoot('shown');

  const button = frame.locator('button:visible').first();
  if ((await button.count()) > 0) {
    await button.click({ timeout: 3000 }).catch(() => undefined);
    await page.waitForTimeout(500);
    const opened = (await frame.evaluate(MEASURE_SCRIPT)) as FitMeasure;
    const before = new Set(findings.map((f) => f.message));
    findings.push(...judgeFit(profile, `${profile.label}, after its first button`, opened).filter((f) => !before.has(f.message)));
    await shoot('button');
  }
  await context.close();
}
await browser.close();

const title = values.title ?? target.split('/').pop() ?? 'page';
const report = fitReport(title, findings, shots);
writeFileSync(join(out, 'report.md'), report);
writeFileSync(join(out, 'report.json'), `${JSON.stringify({ title, findings, shots }, null, 2)}\n`);
process.stdout.write(`${report}\n`);
process.exit(findings.some((f) => f.level === 'fail') ? 1 : 0);
