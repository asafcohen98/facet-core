// Builds the widget app into one self-contained HTML document (dist/app.html): the script and every
// style are inline, so the app needs no network at all and its resource CSP can stay closed.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build, type Rolldown } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const SCRIPT_SLOT = '<!--facet-app-script-->';

/** Inline script text must not end its own <script> element early. */
export const inlineScript = (js: string): string => js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
export const inlineStyle = (css: string): string => css.replace(/<\/(style)/gi, '<\\/$1');

const result = await build({
  configFile: false,
  logLevel: 'warn',
  root: here('../app'),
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
      input: here('../app/main.tsx'),
      // Libraries' "use client" directives mean nothing in a single browser bundle.
      onwarn: (w, warn) => {
        if (w.code !== 'MODULE_LEVEL_DIRECTIVE') warn(w);
      },
      output: { format: 'es', codeSplitting: false, entryFileNames: 'app.js' },
    },
  },
});

const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[];
let js = '';
let css = '';
for (const o of outputs) {
  for (const item of o.output) {
    if (item.type === 'chunk') js += item.code;
    else if (item.fileName.endsWith('.css')) css += String(item.source);
    else throw new Error(`unexpected asset ${item.fileName}: the app must be self-contained`);
  }
}
const template = readFileSync(here('../app/index.html'), 'utf8');
if (!template.includes(SCRIPT_SLOT)) throw new Error('app/index.html has no script slot');
const html = template.replace(
  SCRIPT_SLOT,
  () => `${css === '' ? '' : `<style>${inlineStyle(css)}</style>\n    `}<script type="module">${inlineScript(js)}</script>`,
);
mkdirSync(here('../dist'), { recursive: true });
writeFileSync(here('../dist/app.html'), html);
process.stdout.write(`widget app: dist/app.html, ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB\n`);
