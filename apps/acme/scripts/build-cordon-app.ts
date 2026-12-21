// Builds Acme's MCP App: its own invoice table as one self-contained HTML page (dist/cordon/invoices.html).
// Cordon's MCP server fetches it (CORDON_WIDGET_APPS) and gives it to the agent in place of the generic
// widget. Script and styles are inline, so the page needs no network inside the agent.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build, type Rolldown } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const SLOT = '<!--acme-cordon-app-script-->';
const inlineScript = (js: string) => js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const inlineStyle = (css: string) => css.replace(/<\/(style)/gi, '<\\/$1');

const result = await build({
  configFile: false,
  logLevel: 'warn',
  root: here('../src/cordon-app'),
  plugins: [react(), tailwindcss()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    write: false,
    minify: true,
    target: 'es2022',
    cssCodeSplit: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    modulePreload: false,
    rollupOptions: {
      input: here('../src/cordon-app/main.tsx'),
      onwarn: (w, warn) => {
        if (w.code !== 'MODULE_LEVEL_DIRECTIVE') warn(w);
      },
      output: { format: 'es', codeSplitting: false, entryFileNames: 'app.js' },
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
const template = readFileSync(here('../src/cordon-app/index.html'), 'utf8');
if (!template.includes(SLOT)) throw new Error('src/cordon-app/index.html has no script slot');
const html = template.replace(SLOT, () => `${css === '' ? '' : `<style>${inlineStyle(css)}</style>\n    `}<script type="module">${inlineScript(js)}</script>`);
mkdirSync(here('../dist/cordon'), { recursive: true });
writeFileSync(here('../dist/cordon/invoices.html'), html);
process.stdout.write(`acme cordon app: dist/cordon/invoices.html, ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB\n`);
