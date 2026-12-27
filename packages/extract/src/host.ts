// Opens a lifted widget page in Chromium, inside the stand-in MCP host (check/host.ts) with the host's CSP
// and no network at all. Node answers Cordon's side of every call, so a check sees each one.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Frame, Page } from '@playwright/test';
import { withHostCsp } from '@facet/mcp-apps';
import { build, type Rolldown } from 'vite';
import { VIEW_META, type CordonRequest, type CordonResponse } from './runtime';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
let hostJs: Promise<string> | undefined;

function hostScript(): Promise<string> {
  hostJs ??= (async () => {
    const built = await build({
      configFile: false,
      logLevel: 'warn',
      root: here('../check'),
      build: { write: false, minify: false, target: 'es2022', modulePreload: false, rollupOptions: { input: here('../check/host.ts'), output: { format: 'es', codeSplitting: false, entryFileNames: 'host.js' } } },
    });
    let js = '';
    for (const o of (Array.isArray(built) ? built : [built]) as Rolldown.RolldownOutput[]) for (const item of o.output) if (item.type === 'chunk') js += item.code;
    return js;
  })();
  return hostJs;
}

export interface HostFrame {
  readonly width: number;
  readonly theme: 'light' | 'dark';
  readonly platform: 'desktop' | 'mobile';
  readonly touch: boolean;
  readonly maxHeight: number;
}

/** A call as it reached the host: the app's request and the open view's key it came with, if any. */
export type HostedRequest = CordonRequest & { readonly view?: string | undefined };

/** The widget tool result the host hands the page when it opens: the open view's key, in `_meta`. */
export type OpenResult = { readonly content: readonly unknown[]; readonly structuredContent?: unknown; readonly _meta?: Record<string, unknown> };
const standInOpen = async (): Promise<OpenResult> => ({ content: [{ type: 'text', text: 'Showing it to the person.' }], structuredContent: {}, _meta: { [VIEW_META]: 'check-open-view-key' } });

export const DESKTOP: HostFrame = { width: 720, theme: 'light', platform: 'desktop', touch: false, maxHeight: 640 };

export interface Opened {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly frame: Frame;
  /** Requests that reached the network (each one a failure: the page should use only the MCP bridge). */
  readonly escaped: string[];
  /** Content Security Policy refusals the browser reported. */
  readonly csp: string[];
  /** Uncaught errors and console errors in the page. */
  readonly errors: string[];
  /** The page's own record of what its network layer refused, if it has one. */
  blocked(): Promise<string[]>;
  /** Which fields of each JSON answer the page read, by "METHOD path" (see runtime.ts). */
  reads(): Promise<Record<string, string[]>>;
  /** Tools other than facet_http and facet_part, and host features (chat message, model context, sampling, links). */
  hostUse(): Promise<string[]>;
  /** Calls that came without the key of the view the host opened (Cordon refuses those). */
  withoutView(): Promise<string[]>;
  /** Waits until no call has reached Cordon for `quietMs`, at most `maxMs`. */
  settle(quietMs?: number, maxMs?: number): Promise<void>;
}

/**
 * `open` is the widget tool's result, as the host got it when the assistant called the tool; the host
 * hands it to the page once the page connects, as Claude does. By default, a stand-in with a view key.
 */
/**
 * `parts` are the parts of a page too large for one file (see parts.ts), which the host passes on from
 * Cordon (facet_part) as the page's loader asks for them.
 */
export async function openInHost(browser: Browser, appHtml: string, answer: (req: HostedRequest) => Promise<CordonResponse>, frameSpec: HostFrame = DESKTOP, open: () => Promise<OpenResult> = standInOpen, parts: Readonly<Record<string, string>> = {}): Promise<Opened> {
  const js = await hostScript();
  const template = readFileSync(here('../check/index.html'), 'utf8');
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const html = template
    .replace('<!--check-config-->', () => `<script>window.__CHECK__ = ${json({ ...frameSpec, appHtml: withHostCsp(appHtml) })};</script>`)
    .replace('<!--check-host-script-->', () => `<script type="module">${js.replace(/<\/(script)/gi, '<\\/$1')}</script>`);
  const context = await browser.newContext({ viewport: { width: frameSpec.width + 40, height: 900 }, colorScheme: frameSpec.theme, hasTouch: frameSpec.touch });
  const escaped: string[] = [];
  await context.route('**/*', async (route) => {
    escaped.push(route.request().url());
    await route.abort();
  });
  // The page notes which fields of each answer it reads (see runtime.ts), for `manifest:suggest`.
  await context.addInitScript(() => {
    (globalThis as unknown as { __CORDON_RECORD__: boolean }).__CORDON_RECORD__ = true;
  });
  const page = await context.newPage();
  let last = Date.now();
  await page.exposeFunction('__cordonAnswer', async (req: HostedRequest) => {
    last = Date.now();
    return answer(req);
  });
  await page.exposeFunction('__cordonPart', async (file: string) => {
    last = Date.now();
    return Object.hasOwn(parts, file) ? parts[file] : null;
  });
  let opened: OpenResult | undefined;
  await page.exposeFunction('__cordonOpen', async () => {
    opened ??= await open();
    return opened;
  });
  const csp: string[] = [];
  const errors: string[] = [];
  page.on('console', (m) => {
    const t = m.text();
    if (/Content Security Policy/i.test(t)) csp.push(t.slice(0, 240));
    else if (m.type() === 'error') errors.push(t.slice(0, 240));
  });
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 240)));
  await page.setContent(html, { waitUntil: 'load' });
  let frame: Frame | undefined;
  for (let i = 0; i < 50 && frame === undefined; i += 1) {
    frame = page.frames().find((f) => f !== page.mainFrame());
    if (frame === undefined) await page.waitForTimeout(100);
  }
  if (frame === undefined) throw new Error('the widget frame never appeared');
  const f = frame;
  return {
    context,
    page,
    frame: f,
    escaped,
    csp,
    errors,
    blocked: () => f.evaluate(() => (globalThis as unknown as { __CORDON_NET__?: { blocked: string[] } }).__CORDON_NET__?.blocked ?? []),
    reads: () => f.evaluate(() => (globalThis as unknown as { __CORDON_NET__?: { reads?: Record<string, string[]> } }).__CORDON_NET__?.reads ?? {}),
    hostUse: () => page.evaluate(() => {
      const st = (window as unknown as { __CHECK_STATE__: { toolCalls: string[]; hostUse: string[] } }).__CHECK_STATE__;
      return [...st.toolCalls.filter((t) => t !== 'facet_http' && t !== 'facet_part').map((t) => `tools/call ${t}`), ...st.hostUse];
    }),
    withoutView: () => page.evaluate(() => (window as unknown as { __CHECK_STATE__: { withoutView: string[] } }).__CHECK_STATE__.withoutView),
    settle: async (quietMs = 800, maxMs = 8000) => {
      const start = Date.now();
      await page.waitForTimeout(quietMs);
      while (Date.now() - start < maxMs && Date.now() - last < quietMs) await page.waitForTimeout(100);
    },
  };
}
