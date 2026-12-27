// Checks a lifted widget the way it will run inside an agent, and says which parts work and which do not:
// does it render, which API calls it makes and whether Cordon can answer each (by the company's API
// description and manifest), what each button does, which destinations it tried that only work outside an
// agent, and whether it fits the agent's frame. The result is a report a person can read and a JSON file
// the console can show.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { FIT_PROFILES, MEASURE_SCRIPT, checkPageFile, judgeFit, type FitMeasure } from '@facet/mcp-apps';
import type { ApiMap } from './apimap';
import { DESKTOP, openInHost } from './host';
import type { CordonRequest, CordonResponse } from './runtime';

export type Level = 'fail' | 'warn' | 'ok';

export interface CallReport {
  readonly call: string;
  readonly operationId?: string | undefined;
  readonly usedBy: readonly string[];
  /** `shape`: no sample, so the check answered with made-up values in the API description's shape. */
  readonly answer: 'sample' | 'shape' | 'no-sample' | 'unmapped';
  readonly status: number;
}

export interface ButtonReport {
  readonly label: string;
  readonly calls: readonly string[];
  readonly errors: readonly string[];
  readonly blocked: readonly string[];
}

export interface Finding {
  readonly level: Level;
  readonly area: 'render' | 'data' | 'button' | 'network' | 'host' | 'fit';
  readonly message: string;
}

export interface InspectReport {
  readonly widget: string;
  readonly bytes: number;
  /** For a page in parts: how many, and their size in all, which Cordon serves as the page needs them. */
  readonly parts?: { readonly count: number; readonly bytes: number } | undefined;
  readonly router: string;
  readonly rendered: { readonly text: number; readonly errors: readonly string[] };
  readonly calls: readonly CallReport[];
  readonly buttons: readonly ButtonReport[];
  readonly blocked: readonly string[];
  readonly escaped: readonly string[];
  /** What the page asked of the host beyond Cordon's bridge. */
  readonly hostUse: readonly string[];
  readonly findings: readonly Finding[];
  readonly passed: boolean;
}

/** Sample answers, by "METHOD /path" (query optional) or by operationId. */
export type Samples = Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>;

/** Cordon's side during the check: sample answers for calls the manifest maps, a refusal for the rest. */
export function sampleGateway(samples: Samples, map: ApiMap | undefined) {
  const calls: CallReport[] = [];
  // Every call as the page sent it, body included, for `manifest:suggest`: kept beside the report on this
  // machine only, never in the report the console gets.
  const recorded: { method: string; path: string; body?: string; reads?: string[] }[] = [];
  const shaped = (stand: unknown): CordonResponse => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(stand) });
  const answer = async (req: CordonRequest): Promise<CordonResponse> => {
    const call = `${req.method} ${req.path}`;
    if (recorded.length < 500) recorded.push({ method: req.method, path: req.path, ...(req.body === undefined ? {} : { body: req.body.slice(0, 100_000) }) });
    const m = map?.(req.method, req.path) ?? { usedBy: ['(no manifest given)'] };
    if (m.usedBy.length === 0) {
      calls.push({ call, operationId: m.operationId, usedBy: [], answer: 'unmapped', status: 404 });
      // Still answered in the API's shape, so the page goes on and the check sees which fields it reads;
      // the report fails the call all the same, since Cordon will refuse it.
      if (m.stand !== undefined) return shaped(m.stand);
      return { status: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'Cordon has no mapping for this call' }) };
    }
    const s = samples[call] ?? samples[`${req.method} ${req.path.split('?')[0] ?? ''}`] ?? (m.operationId === undefined ? undefined : samples[m.operationId]);
    if (s === undefined && m.stand !== undefined) {
      calls.push({ call, operationId: m.operationId, usedBy: m.usedBy, answer: 'shape', status: 200 });
      return shaped(m.stand);
    }
    if (s === undefined) {
      calls.push({ call, operationId: m.operationId, usedBy: m.usedBy, answer: 'no-sample', status: 501 });
      return { status: 501, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'No sample answer for this call' }) };
    }
    const status = s.status ?? 200;
    calls.push({ call, operationId: m.operationId, usedBy: m.usedBy, answer: 'sample', status });
    const body = s.body === undefined ? undefined : typeof s.body === 'string' ? s.body : JSON.stringify(s.body);
    return { status, headers: { 'content-type': 'application/json', ...(s.headers ?? {}) }, ...(body === undefined ? {} : { body }) };
  };
  /** Notes, on the first recorded call of each, which fields the page read off its answer. */
  const noteReads = (reads: Record<string, string[]>) => {
    for (const [call, paths] of Object.entries(reads)) {
      const r = recorded.find((x) => `${x.method} ${x.path.split('?')[0] ?? x.path}` === call);
      if (r !== undefined) r.reads = [...new Set([...(r.reads ?? []), ...paths])].slice(0, 300);
    }
  };
  return { answer, calls, recorded, noteReads };
}

const uniq = <T,>(xs: readonly T[]) => [...new Set(xs)];

/** Turns what the browser saw into findings. Pure, so it is tested without a browser. */
export function judge(raw: Omit<InspectReport, 'findings' | 'passed'>, fit: readonly Finding[]): InspectReport {
  const f: Finding[] = [];
  if (raw.rendered.text === 0) f.push({ level: 'fail', area: 'render', message: 'Nothing rendered inside the agent.' });
  for (const e of uniq(raw.rendered.errors)) f.push({ level: 'fail', area: 'render', message: `Error while rendering: ${e}` });
  const byCall = new Map(raw.calls.map((c) => [c.call, c]));
  // A call that a button makes is reported once, with the button, which says what stops working.
  const fromButtons = new Set(raw.buttons.flatMap((b) => b.calls));
  for (const c of byCall.values()) {
    if (c.answer === 'unmapped' && fromButtons.has(c.call)) continue;
    if (c.answer === 'unmapped') {
      f.push({ level: 'fail', area: 'data', message: c.operationId === undefined ? `${c.call} is not in your API description, so Cordon cannot answer it.` : `${c.call} (${c.operationId}) is in your API but not in the manifest, so Cordon cannot answer it.` });
    } else if (c.answer === 'shape') {
      f.push({ level: 'warn', area: 'data', message: `${c.call} maps to ${c.usedBy.join(', ')}; the check had no sample answer for it, so it answered with made-up values in your API's shape.` });
    } else if (c.answer === 'no-sample') {
      f.push({ level: 'warn', area: 'data', message: `${c.call} maps to ${c.usedBy.join(', ')}, but the check had no sample answer for it, so what follows it was not tested.` });
    }
  }
  for (const b of raw.buttons) {
    const bad = b.calls.map((c) => byCall.get(c)).filter((c) => c?.answer === 'unmapped');
    if (bad.length > 0) f.push({ level: 'fail', area: 'button', message: `"${b.label}" will not work inside an agent: it calls ${bad.map((c) => c?.call).join(', ')}, which Cordon cannot answer.` });
    else if (b.blocked.length > 0) f.push({ level: 'fail', area: 'button', message: `"${b.label}" will not work inside an agent: it reaches ${b.blocked.join(', ')}, outside Cordon.` });
    else if (b.errors.length > 0) f.push({ level: 'fail', area: 'button', message: `"${b.label}" threw: ${uniq(b.errors).join(' | ')}` });
    else f.push({ level: 'ok', area: 'button', message: `"${b.label}" works${b.calls.length === 0 ? ' (no API call)' : `: ${uniq(b.calls).join(', ')}`}.` });
  }
  for (const d of uniq(raw.blocked)) f.push({ level: 'warn', area: 'network', message: `It tried to reach ${d}, which Cordon refused in the page. Whatever depends on it (analytics, live updates, a third-party API) does not run inside an agent.` });
  for (const e of uniq(raw.escaped)) f.push({ level: 'fail', area: 'network', message: `A request reached the network: ${e}.` });
  // The network is closed, but the page can still talk to the agent's host. Whatever reaches the chat or the
  // model's context is outside Cordon's gates, so a widget should do none of it.
  for (const h of uniq(raw.hostUse)) {
    const kind = h.split(/[: ]/)[0] ?? h;
    const toModel = kind === 'ui/message' || kind === 'ui/update-model-context' || kind === 'sampling/createMessage' || kind === 'tools/call';
    f.push(toModel
      ? { level: 'fail', area: 'host', message: `It used ${h}. That puts text in front of the agent's model outside Cordon's gates (it could carry what the person sees, or instructions). Remove it, or find which dependency does it.` }
      : { level: 'warn', area: 'host', message: `It used ${h}. The host asks the person first, but check that the widget means to.` });
  }
  f.push(...fit);
  const ok = raw.rendered.text > 0 && raw.rendered.errors.length === 0;
  if (ok) f.unshift({ level: 'ok', area: 'render', message: `It renders inside the app's own providers (${raw.router === 'none' ? 'no router' : `${raw.router} swapped for a memory router`}).` });
  const mapped = [...byCall.values()].filter((c) => c.answer === 'sample');
  if (mapped.length > 0) f.splice(ok ? 1 : 0, 0, { level: 'ok', area: 'data', message: `Cordon answers ${mapped.map((c) => `${c.call} (${c.usedBy.join(', ')})`).join('; ')}.` });
  return { ...raw, findings: f, passed: !f.some((x) => x.level === 'fail') };
}

export function reportMarkdown(r: InspectReport): string {
  const mark = { ok: 'Works', warn: 'Check', fail: 'Fails' } as const;
  const fails = r.findings.filter((f) => f.level === 'fail').length;
  return [
    `# ${r.widget} inside an agent`,
    '',
    fails === 0 ? 'Everything the check tried works inside an agent.' : `${String(fails)} thing(s) will not work inside an agent.`,
    '',
    r.parts === undefined ? `Page: ${String(Math.round(r.bytes / 1024))} KiB, one file.` : `Page: ${String(Math.round(r.bytes / 1024))} KiB, plus ${String(r.parts.count)} parts (${String(Math.round(r.parts.bytes / 1024))} KiB) that Cordon serves as the page needs them.`,
    '',
    ...r.findings.map((f) => `- **${mark[f.level]}** (${f.area}) ${f.message}`),
    '',
  ].join('\n');
}

export interface InspectOptions {
  readonly widget: string;
  readonly html: string;
  readonly bytes: number;
  readonly router: string;
  readonly samples?: Samples | undefined;
  readonly map?: ApiMap | undefined;
  /** The parts of a page too large for one file, by name (see parts.ts). */
  readonly parts?: Readonly<Record<string, string>> | undefined;
  /** Folder for report.md, report.json and screenshots. */
  readonly out: string;
  /** At most this many buttons are pressed, each on a fresh page. */
  readonly maxButtons?: number | undefined;
}

/**
 * A picture of the widget as the host shows it. A page that never stops changing its size can't be pictured
 * on its own: say so, as something that will not work in a chat, and picture the whole host page instead.
 */
async function picture(page: Page, path: string, errors: string[]): Promise<void> {
  try {
    await page.locator('iframe[data-check=app]').screenshot({ path, timeout: 10_000 });
  } catch {
    const resizes = (await page.evaluate('window.__CHECK_RESIZES__ || 0').catch(() => 0)) as number;
    errors.push(`the page kept changing its size${resizes > 0 ? ` (${String(resizes)} times)` : ''}, so the host could never settle it; it may size itself to its frame (height: 100vh or 100%)`);
    await page.screenshot({ path }).catch(() => undefined);
  }
}

export async function inspectWidget(opts: InspectOptions): Promise<InspectReport> {
  mkdirSync(opts.out, { recursive: true });
  // CORDON_CHROMIUM: a Chromium of your own, where Playwright's download is out of reach.
  const own = process.env.CORDON_CHROMIUM;
  const browser = await chromium.launch(own === undefined || own === '' ? {} : { executablePath: own, args: ['--no-sandbox', '--disable-gpu'] });
  try {
    const gw = sampleGateway(opts.samples ?? {}, opts.map);
    const first = await openInHost(browser, opts.html, gw.answer, DESKTOP, undefined, opts.parts);
    await first.settle();
    const text = ((await first.frame.locator('body').innerText().catch(() => '')) ?? '').trim().length;
    await picture(first.page, join(opts.out, 'shown.png'), first.errors);
    const labels = (await first.frame.locator('button:visible').evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim()))).slice(0, opts.maxButtons ?? 8);
    const blocked = [...(await first.blocked())];
    const escaped = [...first.escaped];
    const hostUse = [...(await first.hostUse())];
    const errors = [...first.errors];
    gw.noteReads(await first.reads().catch(() => ({})));
    await first.context.close();

    const buttons: ButtonReport[] = [];
    for (const [i, label] of labels.entries()) {
      const o = await openInHost(browser, opts.html, gw.answer, DESKTOP, undefined, opts.parts);
      await o.settle();
      const before = gw.calls.length;
      const blockedBefore = (await o.blocked()).length;
      const errBefore = o.errors.length;
      await o.frame.locator('button:visible').nth(i).click({ timeout: 3000 }).catch((e: unknown) => o.errors.push(`could not press it: ${String(e).slice(0, 120)}`));
      await o.settle();
      buttons.push({ label: label === '' ? `button ${String(i + 1)}` : label, calls: gw.calls.slice(before).map((c) => c.call), errors: o.errors.slice(errBefore), blocked: (await o.blocked()).slice(blockedBefore) });
      escaped.push(...o.escaped);
      hostUse.push(...(await o.hostUse()));
      gw.noteReads(await o.reads().catch(() => ({})));
      await o.context.close();
    }

    const fit: Finding[] = checkPageFile(opts.html).map((x) => ({ level: x.level, area: 'fit' as const, message: x.message }));
    for (const p of FIT_PROFILES) {
      const o = await openInHost(browser, opts.html, sampleGateway(opts.samples ?? {}, opts.map).answer, { ...DESKTOP, width: p.width, theme: p.theme, platform: p.platform, touch: p.touch, maxHeight: p.maxHeight }, undefined, opts.parts);
      await o.settle();
      const m = (await o.frame.evaluate(MEASURE_SCRIPT)) as FitMeasure;
      for (const x of judgeFit(p, p.label, m)) fit.push({ level: x.level === 'fail' ? 'fail' : 'warn', area: 'fit', message: `${x.where}: ${x.message}` });
      await picture(o.page, join(opts.out, `${p.id}.png`), o.errors);
      await o.context.close();
    }

    const parts = opts.parts === undefined ? undefined : { count: Object.keys(opts.parts).length, bytes: Object.values(opts.parts).reduce((n, p) => n + Buffer.byteLength(p), 0) };
    const report = judge({ widget: opts.widget, bytes: opts.bytes, ...(parts === undefined ? {} : { parts }), router: opts.router, rendered: { text, errors }, calls: gw.calls, buttons, blocked, escaped, hostUse }, fit);
    writeFileSync(join(opts.out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(opts.out, 'calls.json'), `${JSON.stringify(gw.recorded, null, 2)}\n`);
    writeFileSync(join(opts.out, 'report.md'), reportMarkdown(report));
    return report;
  } finally {
    await browser.close();
  }
}
