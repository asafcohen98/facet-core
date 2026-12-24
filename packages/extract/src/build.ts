// Builds one widget of a company's app into a self-contained MCP App page: the app's own code and
// providers, Cordon's network layer first, the router opened at the widget's page, script and styles
// inline. Uses the app's own Vite config, so its plugins, aliases and CSS pipeline apply.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin, type Rolldown } from 'vite';
import { widgetEntry, type WidgetEntry, type WidgetSpec } from './root';
import { isSvelteRoot, SVELTE_ROUTER, SVELTE_ROUTER_SHIM, svelteWidgetEntry, usesSvelteRouter } from './svelte';
import { isVueRoot, vueRouterShim, vueWidgetEntry } from './vue';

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
}

export interface ExtractResult {
  readonly html: string;
  readonly bytes: number;
  readonly router: WidgetEntry['router'];
  /** The app's framework, read from its root file. */
  readonly framework: Framework;
}

export type Framework = 'react' | 'vue' | 'svelte';

const RUNTIME_ID = 'virtual:cordon-runtime';
const ENTRY_ID = 'virtual:cordon-entry';
const VUE_ROUTER_ID = 'virtual:cordon-vue-router';
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const extApps = fileURLToPath(import.meta.resolve('@modelcontextprotocol/ext-apps'));
const inlineScript = (js: string) => js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const inlineStyle = (css: string) => css.replace(/<\/(style)/gi, '<\\/$1');
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

/** The module that installs Cordon's network layer inside the agent, before the app's code runs. */
export function runtimeModule(apiOrigins: readonly string[], relative: boolean): string {
  return [
    `import { App } from ${JSON.stringify(extApps)};`,
    `import { installCordonNetwork, mcpTransport } from ${JSON.stringify(here('./runtime.ts'))};`,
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
  const framework: Framework = isVueRoot(source) ? 'vue' : isSvelteRoot(source) ? 'svelte' : 'react';
  const svelteRouted = framework === 'svelte' && usesSvelteRouter(appDir);
  const entry =
    framework === 'vue' ? vueWidgetEntry(mainFile, source, opts.widget, RUNTIME_ID)
    : framework === 'svelte' ? svelteWidgetEntry(mainFile, source, opts.widget, RUNTIME_ID, svelteRouted)
    : widgetEntry(mainFile, source, opts.widget, RUNTIME_ID);
  const entryType = framework === 'react' ? (/\.jsx?$/.test(mainFile) ? 'jsx' : 'tsx') : /\.m?js$/.test(mainFile) ? 'js' : 'ts';
  let usesVueRouter = false;
  const virtual: Plugin = {
    name: 'cordon-widget-entry',
    enforce: 'pre',
    resolveId: (id, importer) => {
      if (id === RUNTIME_ID || id === ENTRY_ID) return `\0${id}`;
      // A Vue app's router is made with a memory history at the widget's page (see vue.ts); the shim itself
      // imports the real vue-router.
      if (framework === 'vue' && id === 'vue-router' && importer !== `\0${VUE_ROUTER_ID}`) {
        usesVueRouter = true;
        return `\0${VUE_ROUTER_ID}`;
      }
      // A Svelte app's router gives way to the stand-in that shows only the widget (see svelte.ts); the
      // stand-in itself imports the real router.
      if (framework === 'svelte' && id === SVELTE_ROUTER && importer !== SVELTE_ROUTER_SHIM) return SVELTE_ROUTER_SHIM;
      return null;
    },
    load: (id) => {
      if (id === `\0${RUNTIME_ID}`) return opts.withoutNetworkLayer === true ? 'export {};' : runtimeModule(opts.apiOrigins, opts.relative === true);
      // The entry stands in for the app's root file: same folder, so its own relative paths still hold.
      if (id === `\0${ENTRY_ID}`) return { code: entry.code, moduleType: entryType };
      if (id === `\0${VUE_ROUTER_ID}`) return { code: vueRouterShim(opts.widget), moduleType: 'js' };
      return null;
    },
  };
  const configFile = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'].map((f) => join(appDir, f)).find((f) => existsSync(f));
  const result = await build({
    configFile: configFile ?? false,
    // The stand-in router lives in this package: its svelte imports must be the app's own copies.
    ...(framework === 'svelte' ? { resolve: { dedupe: ['svelte', SVELTE_ROUTER] } } : {}),
    root: appDir,
    logLevel: 'warn',
    plugins: [virtual],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false,
      minify: true,
      target: 'es2022',
      cssCodeSplit: false,
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      modulePreload: false,
      rollupOptions: {
        input: ENTRY_ID,
        onwarn: (w, warn) => {
          if (w.code !== 'MODULE_LEVEL_DIRECTIVE') warn(w);
        },
        output: { format: 'es', codeSplitting: false, entryFileNames: 'widget.js' },
      },
    },
  });
  let js = '';
  let css = '';
  for (const o of (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[]) {
    for (const item of o.output) {
      if (item.type === 'chunk') js += item.code;
      else if (item.fileName.endsWith('.css')) css += String(item.source);
      else throw new Error(`unexpected asset ${item.fileName}: the page must be self-contained`);
    }
  }
  const title = escapeHtml(opts.title ?? opts.widget.exportName);
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    ${css === '' ? '' : `<style>${inlineStyle(css)}</style>`}
  </head>
  <body>
    <div id="${escapeHtml(entry.mountId)}"></div>
    <script type="module">${inlineScript(js)}</script>
  </body>
</html>
`;
  if (opts.out !== undefined) {
    mkdirSync(dirname(resolve(opts.out)), { recursive: true });
    writeFileSync(resolve(opts.out), html);
  }
  return { html, bytes: Buffer.byteLength(html), router: usesVueRouter ? 'vue-router' : entry.router, framework };
}
