// Builds one widget of a company's app into a self-contained MCP App page: the app's own code and
// providers, Cordon's network layer first, the router opened at the widget's page, script and styles
// inline. Uses the app's own Vite config, so its plugins, aliases and CSS pipeline apply.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MAX_APP_BYTES } from '@facet/mcp-apps';
import { build, type Plugin, type ResolvedConfig, type Rolldown } from 'vite';
import { ANGULAR_ROUTER, angularCliBuild, angularCliStyleImports, angularRootTag, angularRouterShim, angularWidgetEntry, isAngularRoot } from './angular';
import { wrapPart, type FontPart, type PartsPlan } from './parts';
import { historyShim, widgetEntry, type WidgetEntry, type WidgetSpec } from './root';
import { isSvelteRoot, SVELTE_ROUTER, SVELTE_ROUTER_SHIM, svelteWidgetEntry, usesSvelteRouter } from './svelte';
import { isVueRoot, vueRouterShim, vueWidgetEntry } from './vue';

/**
 * Old font formats a font also offers as WOFF or WOFF2, left out: every browser an agent runs in reads WOFF,
 * and inlined, the fallbacks (EOT for old Internet Explorer, SVG for old iOS, TrueType) can double a page.
 */
export function trimFontFallbacks(css: string): string {
  return css.replace(/@font-face\s*\{/g, '\u0000$&').split('\u0000').map((part) => {
    if (!part.startsWith('@font-face')) return part;
    const close = closing(part, part.indexOf('{'));
    if (close < 0) return part;
    const body = part.slice(part.indexOf('{') + 1, close);
    const decls = splitTop(body, ';');
    if (!decls.some((d) => /^\s*src\s*:/.test(d) && /format\(\s*['"]?woff2?['"]?\s*\)/.test(d))) return part;
    const kept = decls.flatMap((d) => {
      if (!/^\s*src\s*:/.test(d)) return [d];
      const list = splitTop(d.slice(d.indexOf(':') + 1), ',').filter((e) => !/format\(\s*['"]?(embedded-opentype|svg|truetype)['"]?\s*\)/.test(e) && !/^\s*url\((?:[^)]*\.eot|data:application\/vnd\.ms-fontobject)[^)]*\)\s*$/.test(e));
      return list.length === 0 ? [] : [`src:${list.join(',')}`];
    });
    return `${part.slice(0, part.indexOf('{') + 1)}${kept.join(';')}${part.slice(close)}`;
  }).join('');
}

/** Splits on a separator outside parentheses and quotes (a data URL holds `;` and `,`). */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote !== '') { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === sep && depth === 0) { out.push(s.slice(from, i)); from = i + 1; }
  }
  out.push(s.slice(from));
  return out.filter((x) => x.trim() !== '');
}

/** Where the block opened at `open` closes. */
function closing(s: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (quote !== '') { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '}' && depth === 0) return i;
  }
  return -1;
}

/** Each reference to a built asset (assets/x.svg, ./assets/x.svg or /assets/x.svg) as its data URL. */
export function inlineAssets(code: string, assets: readonly (readonly [string, string])[]): string {
  let out = code;
  for (const [name, url] of assets) out = out.replace(new RegExp(`(?:\\.?/)?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'), url);
  return out;
}

/**
 * What the app's own page (index.html) puts around its code: the classic inline scripts in its head, which
 * set globals the app reads at start (a config object, say), and the elements in its body the app mounts
 * or portals into. Its own scripts with a src, its module scripts and everything else are left out.
 */
export function pageShell(html: string): { readonly headScripts: readonly string[]; readonly body: string | undefined } {
  const head = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? '';
  const headScripts = [...head.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attrs = '']) => !/\bsrc\s*=/i.test(attrs) && !/\btype\s*=\s*["']?(module|importmap|application\/ld\+json)/i.test(attrs))
    .map(([, , code = '']) => code.trim())
    .filter((code) => code !== '');
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const body = bodyMatch?.[1]?.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  return { headScripts, body: body === undefined || body === '' ? undefined : body };
}

/** The app's index.html as its build would make it: the plugins that fill in its template run on it first. */
async function appPage(config: ResolvedConfig | undefined, candidates: readonly string[]): Promise<string | undefined> {
  const file = candidates.find((f) => existsSync(f));
  if (file === undefined) return undefined;
  let html = readFileSync(file, 'utf8');
  if (config !== undefined) {
    html = html.replace(/%(\w+)%/g, (m, k: string) => (k in config.env ? String(config.env[k]) : m));
    for (const p of config.plugins) {
      const hook = p.transformIndexHtml;
      if (hook === undefined || typeof hook === 'function' || hook.order !== 'pre') continue;
      try {
        const out = await (hook.handler as (h: string, ctx: { path: string; filename: string }) => unknown)(html, { path: '/index.html', filename: file });
        if (typeof out === 'string') html = out;
        else if (out !== null && typeof out === 'object' && 'html' in out && typeof out.html === 'string') html = out.html;
      } catch {
        // A template plugin that needs Vite's own build of the page: its part stays unfilled.
      }
    }
  }
  return html;
}

/** The kinds of file a page may carry inside itself. */
const MIME: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject',
};

export interface ExtractOptions {
  /** The app's folder (where its vite.config lives). */
  readonly app: string;
  /** The file that mounts the app, relative to `app`, such as src/main.tsx. */
  readonly main: string;
  readonly widget: WidgetSpec;
  /** The app's API origins; relative URLs count too when `relative` is true. */
  readonly apiOrigins: readonly string[];
  readonly relative?: boolean | undefined;
  readonly title?: string | undefined;
  /** Where to write the page; omit to only return it. */
  readonly out?: string | undefined;
  /**
   * Leave Cordon's network layer out. Only for the browser check, which proves that the host's CSP still
   * refuses the app's own calls when nothing reroutes them.
   */
  readonly withoutNetworkLayer?: boolean | undefined;
  /** For a React Router 5 app whose pages can't be found on their own: the element in the root file that shows them. */
  readonly outlet?: string | undefined;
  /** A page larger than this goes into the agent in parts (see parts.ts). Cordon's limit by default. */
  readonly maxBytes?: number | undefined;
}

export interface ExtractResult {
  readonly html: string;
  readonly bytes: number;
  readonly router: WidgetEntry['router'];
  /** The app's framework, read from its root file. */
  readonly framework: Framework;
  /**
   * For a page too large for one file: the parts Cordon serves to its loader, by name (written beside the
   * page as <name>.parts.json).
   */
  readonly parts?: Readonly<Record<string, string>> | undefined;
}

export type Framework = 'react' | 'vue' | 'svelte' | 'angular';

const RUNTIME_ID = 'virtual:cordon-runtime';
const ENTRY_ID = 'virtual:cordon-entry';
const VUE_ROUTER_ID = 'virtual:cordon-vue-router';
const ANGULAR_ROUTER_ID = 'virtual:cordon-angular-router';
const HISTORY_ID = '\0cordon-history:';

/** The major version of the app's react-router, if it has one. */
export function reactRouterMajor(appDir: string): number | undefined {
  try {
    const pkg = createRequire(join(appDir, 'package.json')).resolve('react-router/package.json');
    const major = Number.parseInt(String((JSON.parse(readFileSync(pkg, 'utf8')) as { version?: string }).version), 10);
    return Number.isNaN(major) ? undefined : major;
  } catch {
    return undefined;
  }
}
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const extApps = fileURLToPath(import.meta.resolve('@modelcontextprotocol/ext-apps'));
const inlineScript = (js: string) => js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const inlineStyle = (css: string) => css.replace(/<\/(style)/gi, '<\\/$1');
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

/** The module that installs Cordon's network layer inside the agent, before the app's code runs. */
export function runtimeModule(apiOrigins: readonly string[], relative: boolean): string {
  return [
    `import { App } from ${JSON.stringify(extApps)};`,
    `import { installCordonNetwork, keepFormsInPage, keepStorageInPage, keepUrlsWorking, mcpTransport } from ${JSON.stringify(here('./runtime.ts'))};`,
    `keepFormsInPage(globalThis);`,
    `keepUrlsWorking(globalThis);`,
    `keepStorageInPage(globalThis);`,
    `const app = new App({ name: 'cordon-widget', version: '1.0.0' }, {}, { autoResize: true });`,
    // Before connecting, so the tool result with the open view's key is not missed.
    `const toCordon = mcpTransport(app);`,
    `const ready = app.connect();`,
    `globalThis.__CORDON_NET__ = installCordonNetwork({ apiOrigins: ${JSON.stringify(apiOrigins)}, relative: ${String(relative)}, transport: async (req) => { await ready; return toCordon(req); } });`,
  ].join('\n');
}

export async function extractWidget(opts: ExtractOptions): Promise<ExtractResult> {
  const appDir = resolve(opts.app);
  const mainFile = resolve(appDir, opts.main);
  const source = readFileSync(mainFile, 'utf8');
  const framework: Framework = isVueRoot(source) ? 'vue' : isSvelteRoot(source) ? 'svelte' : isAngularRoot(source) ? 'angular' : 'react';
  const svelteRouted = framework === 'svelte' && usesSvelteRouter(appDir);
  const entry =
    framework === 'vue' ? vueWidgetEntry(mainFile, source, opts.widget, RUNTIME_ID)
    : framework === 'svelte' ? svelteWidgetEntry(mainFile, source, opts.widget, RUNTIME_ID, svelteRouted)
    : framework === 'angular' ? angularWidgetEntry(mainFile, source, opts.widget, RUNTIME_ID, angularRootTag(appDir))
    : widgetEntry(mainFile, source, opts.widget, RUNTIME_ID, { routerMajor: reactRouterMajor(appDir), outlet: opts.outlet });
  const oldRouter = entry.router === 'react-router@5';
  let entryCode = entry.code;
  const entryType = framework === 'react' ? (/\.jsx?$/.test(mainFile) ? 'jsx' : 'tsx') : /\.m?js$/.test(mainFile) ? 'js' : 'ts';
  let usesVueRouter = false;
  let usesAngularRouter = false;
  let resolved: ResolvedConfig | undefined;
  // One file, or (for a page too large for one) CommonJS chunks the loader runs as parts.
  let output: Rolldown.OutputOptions = { format: 'es', codeSplitting: false, entryFileNames: 'widget.js' };
  const virtual: Plugin = {
    name: 'cordon-widget-entry',
    enforce: 'pre',
    // A plugin of the app's (a page-template one, say) may have set the build's input to its own page.
    configResolved(c) {
      resolved = c;
      c.build.rollupOptions.input = ENTRY_ID;
      // The page is one file, with no source map beside it, and the app's ways of splitting its bundle into
      // chunks don't apply.
      c.build.sourcemap = false;
      c.build.rollupOptions.output = output;
    },
    async resolveId(id, importer) {
      if (id === RUNTIME_ID || id === ENTRY_ID) return `\0${id}`;
      // React Router 5 keeps its location in a history from the 'history' package: a browser one becomes a
      // memory one at the widget's page (see root.ts). The stand-in imports the real file the app would get.
      if (oldRouter && id === 'history' && importer !== undefined && !importer.startsWith(HISTORY_ID)) {
        const real = await this.resolve(id, importer, { skipSelf: true });
        if (real !== null) return `${HISTORY_ID}${real.id}`;
      }
      // A Vue app's router is made with a memory history at the widget's page (see vue.ts); the shim itself
      // imports the real vue-router.
      if (framework === 'vue' && id === 'vue-router' && importer !== `\0${VUE_ROUTER_ID}`) {
        usesVueRouter = true;
        return `\0${VUE_ROUTER_ID}`;
      }
      // A Svelte app's router gives way to the stand-in that shows only the widget (see svelte.ts); the
      // stand-in itself imports the real router.
      if (framework === 'svelte' && id === SVELTE_ROUTER && importer !== SVELTE_ROUTER_SHIM) return SVELTE_ROUTER_SHIM;
      // An Angular app's router gets the widget's one route and an in-memory location (see angular.ts).
      if (framework === 'angular' && id === ANGULAR_ROUTER && importer !== `\0${ANGULAR_ROUTER_ID}`) {
        usesAngularRouter = true;
        return `\0${ANGULAR_ROUTER_ID}`;
      }
      return null;
    },
    load: (id) => {
      if (id.startsWith(HISTORY_ID)) return { code: historyShim(opts.widget, id.slice(HISTORY_ID.length)), moduleType: 'js' };
      // In parts, the loader has already set up Cordon's network layer before the app's code arrives.
      if (id === `\0${RUNTIME_ID}`) return opts.withoutNetworkLayer === true || output.format === 'cjs' ? 'export {};' : runtimeModule(opts.apiOrigins, opts.relative === true);
      // The entry stands in for the app's root file: same folder, so its own relative paths still hold.
      if (id === `\0${ENTRY_ID}`) return { code: entryCode, moduleType: entryType };
      if (id === `\0${VUE_ROUTER_ID}`) return { code: vueRouterShim(opts.widget), moduleType: 'js' };
      if (id === `\0${ANGULAR_ROUTER_ID}`) return { code: angularRouterShim(opts.widget), moduleType: 'js' };
      return null;
    },
  };
  const configFile = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'].map((f) => join(appDir, f)).find((f) => existsSync(f));
  const plugins: Plugin[] = [virtual];
  // An Angular CLI app has no Vite config: build it with Analog's Angular plugin, from the app's own
  // dependencies, and its tsconfig and global styles from angular.json.
  if (framework === 'angular' && configFile === undefined) {
    const cli = await angularCliPlugins(appDir);
    plugins.push(...cli.plugins);
    // After the entry's own imports, so Cordon's network layer still comes first.
    entryCode = [entryCode, ...cli.styles].join('\n');
  }
  const run = (cssMinify?: 'esbuild') => build({
    configFile: configFile ?? false,
    // The stand-in router lives in this package: its svelte imports must be the app's own copies.
    ...(framework === 'svelte' ? { resolve: { dedupe: ['svelte', SVELTE_ROUTER] } } : {}),
    root: appDir,
    logLevel: 'warn',
    plugins,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false,
      minify: true,
      ...(cssMinify === undefined ? {} : { cssMinify }),
      target: 'es2022',
      cssCodeSplit: false,
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      modulePreload: false,
      rollupOptions: {
        input: ENTRY_ID,
        onwarn: (w, warn) => {
          if (w.code !== 'MODULE_LEVEL_DIRECTIVE' && !(output.format === 'cjs' && /import\.meta/.test(w.message))) warn(w);
        },
        output,
      },
    },
  });
  let cssMinify: 'esbuild' | undefined;
  const bundle = async (): Promise<Bundle> => {
    // Lightning CSS refuses some CSS that browsers take (a custom property named --x-0.5, say); esbuild's
    // minifier takes it as it is.
    const result = await run(cssMinify).catch((e: unknown) => {
      if (cssMinify === undefined && e instanceof Error && /lightningcss/i.test(e.message)) {
        cssMinify = 'esbuild';
        return run(cssMinify);
      }
      throw e;
    });
    const out: Bundle = { chunks: [], css: '', assets: [] };
    // Vite inlines what it can; an asset it keeps apart (an SVG font with a #fragment, say) goes in as a data URL.
    for (const o of (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[]) {
      for (const item of o.output) {
        if (item.type === 'chunk') out.chunks.push(item);
        else if (item.fileName.endsWith('.css')) out.css += String(item.source);
        else if (item.fileName.endsWith('.map')) continue;
        else {
          const type = MIME[extname(item.fileName).toLowerCase()];
          if (type === undefined) throw new Error(`unexpected asset ${item.fileName}: the page must be self-contained`);
          const bytes = typeof item.source === 'string' ? Buffer.from(item.source) : Buffer.from(item.source);
          out.assets.push([item.fileName, `data:${type};base64,${bytes.toString('base64')}`]);
        }
      }
    }
    out.css = inlineAssets(trimFontFallbacks(out.css), out.assets);
    return out;
  };

  const one = await bundle();
  // The app's index.html is read once the first build has resolved its config.
  const title = escapeHtml(opts.title ?? opts.widget.exportName);
  const shell = framework === 'react' ? pageShell((await appPage(resolved, [...new Set([resolved?.root ?? appDir, appDir, dirname(mainFile)])].map((d) => join(d, 'index.html')))) ?? '') : { headScripts: [], body: undefined };
  const mount = entry.mountTag === undefined ? `<div id="${escapeHtml(entry.mountId)}"></div>` : `<${entry.mountTag}></${entry.mountTag}>`;
  const page = (css: string, script: string) => {
    const body = shell.body !== undefined && entry.mountTag === undefined && new RegExp(`id=["']${entry.mountId.replace(/[^\w-]/g, '')}["']`).test(shell.body) ? shell.body : mount;
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    ${css === '' ? '' : `<style>${inlineStyle(css)}</style>`}
    ${shell.headScripts.map((s) => `<script>${inlineScript(s)}</script>`).join('\n    ')}
  </head>
  <body>
    ${body}
    <script type="module">${inlineScript(script)}</script>
  </body>
</html>
`;
  };

  let html = page(one.css, inlineAssets(one.chunks.map((c) => c.code).join(''), one.assets));
  let parts: Record<string, string> | undefined;
  if (Buffer.byteLength(html) > (opts.maxBytes ?? MAX_APP_BYTES) && opts.withoutNetworkLayer !== true) {
    // Too large for one file: CommonJS chunks, the code the app runs at start split into parts of a size a
    // host passes along easily, and the app's lazy imports as parts of their own.
    output = { format: 'cjs', entryFileNames: 'widget.js', chunkFileNames: 'p-[hash].js' };
    const split = await bundle();
    const fonts = splitFonts(split.css);
    parts = {};
    const deps: Record<string, string[]> = {};
    const pieces: Record<string, number> = {};
    for (const c of split.chunks) {
      const text = wrapPart(c.fileName, inlineAssets(c.code, split.assets), c.dynamicImports);
      deps[c.fileName] = [...c.imports];
      // A chunk larger than one call carries (the app's start-up code, say) goes in pieces, joined again in
      // the page. Its modules stay together: splitting them into chunks of their own would make cycles
      // that CommonJS, unlike the app's own modules, cannot run.
      if (text.length <= PART_CHARS) parts[c.fileName] = text;
      else {
        const n = Math.ceil(text.length / PART_CHARS);
        pieces[c.fileName] = n;
        for (let i = 0; i < n; i++) parts[`${c.fileName}~${String(i)}`] = text.slice(i * PART_CHARS, (i + 1) * PART_CHARS);
      }
    }
    for (const f of fonts.fonts) parts[f.file] = f.data;
    const plan: PartsPlan = { entry: split.chunks.find((c) => c.isEntry)?.fileName ?? 'widget.js', deps, pieces, fonts: fonts.fonts.map(({ file, family }): FontPart => ({ file, family })) };
    html = page(fonts.css, await loaderScript(opts.apiOrigins, opts.relative === true, plan));
  }
  if (opts.out !== undefined) {
    mkdirSync(dirname(resolve(opts.out)), { recursive: true });
    writeFileSync(resolve(opts.out), html);
    if (parts !== undefined) writeFileSync(partsFile(resolve(opts.out)), JSON.stringify({ parts }));
  }
  return { html, bytes: Buffer.byteLength(html), router: usesVueRouter ? 'vue-router' : usesAngularRouter ? ANGULAR_ROUTER : entry.router, framework, ...(parts === undefined ? {} : { parts }) };
}

interface Bundle {
  chunks: Rolldown.OutputChunk[];
  css: string;
  assets: [string, string][];
}

/** A part's largest size, in characters: what one call through the host carries. */
const PART_CHARS = 1_000_000;

/** Where the parts of a page go: beside it, as <name>.parts.json. */
export function partsFile(page: string): string {
  return /\.html?$/i.test(page) ? page.replace(/\.html?$/i, '.parts.json') : `${page}.parts.json`;
}

/**
 * Fonts out of the page: each @font-face rule with its font inlined keeps its descriptors but names a local
 * font that does not exist, and its font (the WOFF2 one, if it offers several) becomes a part the loader
 * adds when the page first wants it.
 */
export function splitFonts(css: string): { css: string; fonts: (FontPart & { data: string })[] } {
  const fonts: (FontPart & { data: string })[] = [];
  const out = css.replace(/@font-face\s*\{/g, '\u0000$&').split('\u0000').map((part) => {
    if (!part.startsWith('@font-face')) return part;
    const open = part.indexOf('{');
    const close = closing(part, open);
    if (close < 0) return part;
    const decls = splitTop(part.slice(open + 1, close), ';');
    const src = decls.find((d) => /^\s*src\s*:/.test(d));
    const family = decls.find((d) => /^\s*font-family\s*:/.test(d));
    if (src === undefined || family === undefined) return part;
    const urls = splitTop(src.slice(src.indexOf(':') + 1), ',').map((e) => /url\(\s*["']?(data:[^"')]+)["']?\s*\)/.exec(e)?.[1]).filter((u): u is string => u !== undefined);
    const data = urls.find((u) => u.startsWith('data:font/woff2')) ?? urls.find((u) => u.startsWith('data:font/woff')) ?? urls[0];
    if (data === undefined || !data.includes(';base64,')) return part;
    const file = `font-${String(fonts.length)}`;
    fonts.push({ file, family: family.slice(family.indexOf(':') + 1).trim(), data });
    const kept = decls.map((d) => (d === src ? `src:local("cordon-${file}")` : d));
    return `${part.slice(0, open + 1)}${kept.join(';')}${part.slice(close)}`;
  }).join('');
  return { css: out, fonts };
}

/** The loader a page in parts carries: Cordon's network layer, then the parts, as the app needs them. */
async function loaderScript(apiOrigins: readonly string[], relative: boolean, plan: PartsPlan): Promise<string> {
  const id = '\0cordon-loader';
  const code = [
    runtimeModule(apiOrigins, relative),
    `import { installParts } from ${JSON.stringify(here('./parts.ts'))};`,
    `void installParts(globalThis, ${JSON.stringify(plan)}, async (file) => { await ready; return toCordon.part(file); }).start();`,
  ].join('\n');
  const built = await build({
    configFile: false,
    logLevel: 'warn',
    root: here('.'),
    plugins: [{ name: 'cordon-loader', resolveId: (i) => (i === id ? i : null), load: (i) => (i === id ? { code, moduleType: 'js' } : null) }],
    build: { write: false, minify: true, target: 'es2022', modulePreload: false, rollupOptions: { input: id, output: { format: 'es', codeSplitting: false, entryFileNames: 'loader.js' } } },
  });
  let js = '';
  for (const o of (Array.isArray(built) ? built : [built]) as Rolldown.RolldownOutput[]) for (const item of o.output) if (item.type === 'chunk') js += item.code;
  return js;
}

async function angularCliPlugins(appDir: string): Promise<{ plugins: Plugin[]; styles: string[] }> {
  const options = angularCliBuild(appDir);
  let analog: string;
  try {
    analog = createRequire(join(appDir, 'package.json')).resolve('@analogjs/vite-plugin-angular');
  } catch {
    throw new Error(`${appDir} is an Angular app with no vite.config. Add @analogjs/vite-plugin-angular (and @angular/build) to its devDependencies, or a vite.config that builds it.`);
  }
  const tsconfig = [options?.tsConfig, 'tsconfig.app.json', 'tsconfig.json'].filter((f): f is string => f !== undefined).map((f) => resolve(appDir, f)).find((f) => existsSync(f));
  const mod = (await import(pathToFileURL(analog).href)) as { default: (o: { tsconfig?: string }) => Plugin | Plugin[] };
  const made = mod.default(tsconfig === undefined ? {} : { tsconfig });
  return { plugins: Array.isArray(made) ? made : [made], styles: options === undefined ? [] : angularCliStyleImports(appDir, options) };
}
