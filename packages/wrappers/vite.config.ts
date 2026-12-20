// The elements origin (dev): serves mount.js and the iframe page from their own origin, separate from
// every customer app, with a strict CSP and Trusted Types. Production builds the same entries.
import { defineConfig, type Plugin } from 'vite';

const PORT = Number(process.env.FACET_ELEMENTS_PORT ?? 5176);
const list = (v: string | undefined, fallback: string): string[] => (v ?? fallback).split(',').map((s) => s.trim()).filter(Boolean);
/** Customer origins allowed to frame elements (frame-ancestors) and to load mount.js. */
const embedOrigins = list(process.env.FACET_EMBED_ORIGINS, 'http://127.0.0.1:5175');
const gateways = list(process.env.FACET_GATEWAYS, `http://127.0.0.1:${process.env.FACET_GATEWAY_PORT ?? '4000'}`);

/** One CSP for everything this origin serves. Inline <style> is needed for scoped styles in shadow roots; no inline script. */
export const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  `connect-src 'self' ${gateways.join(' ')}`,
  `frame-ancestors ${embedOrigins.join(' ')}`,
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');

const elementsOrigin = (): Plugin => ({
  name: 'facet-elements-origin',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://x');
      // Stable public paths for the generated entries.
      if (url.pathname === '/mount.js') req.url = `/generated/halvard/mount.ts${url.search}`;
      if (url.pathname === '/frame.html') req.url = `/generated/halvard/frame.html${url.search}`;
      res.setHeader('Content-Security-Policy', csp);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      next();
    });
  },
});

export default defineConfig({
  plugins: [elementsOrigin()],
  define: {
    'import.meta.env.VITE_FACET_EMBED_ORIGINS': JSON.stringify(embedOrigins.join(',')),
    'import.meta.env.VITE_FACET_GATEWAYS': JSON.stringify(gateways.join(',')),
  },
  cacheDir: process.env.FACET_VITE_CACHE_DIR ?? 'node_modules/.vite',
  server: {
    port: PORT,
    strictPort: true,
    host: '127.0.0.1',
    hmr: false,
    cors: { origin: embedOrigins },
  },
});
