// Two origins, as MCP Apps web hosts need: the host page (5177) and the sandbox proxy (5178), each with
// its own Content Security Policy. Only the host may frame the sandbox; the sandbox may frame nothing
// but its own srcdoc app frame.
import { fileURLToPath } from 'node:url';
import { createServer, type Plugin } from 'vite';

const HOST_PORT = Number(process.env.FACET_MCP_HOST_PORT ?? 5177);
const SANDBOX_PORT = Number(process.env.FACET_MCP_SANDBOX_PORT ?? 5178);
/** Where the two servers listen, and the origins a browser reaches them at (they differ behind a preview's public URLs). */
const LISTEN = process.env.FACET_MCP_HOST_LISTEN ?? '127.0.0.1';
const HOST = process.env.FACET_MCP_HOST_ORIGIN ?? `http://127.0.0.1:${String(HOST_PORT)}`;
const SANDBOX = process.env.FACET_MCP_SANDBOX_ORIGIN ?? `http://127.0.0.1:${String(SANDBOX_PORT)}`;
/** Extra Host headers Vite accepts (a preview's public hostnames, e.g. `.vercel.run`). */
const ALLOWED_HOSTS = process.env.FACET_ALLOWED_HOSTS?.split(',').filter(Boolean) ?? [];
const MCP = process.env.FACET_MCP_URL ?? `http://127.0.0.1:${process.env.MCP_SERVER_PORT ?? '4100'}/mcp`;
const PROXY = process.env.FACET_PROXY_URL ?? 'http://127.0.0.1:4000';
/** The console embeds this host in its harness. */
const CONSOLE = process.env.FACET_CONSOLE_ORIGINS ?? 'http://127.0.0.1:5173 http://localhost:5173';

export const hostCsp = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  `connect-src 'self' ${new URL(MCP).origin} ${new URL(PROXY).origin}`,
  `frame-src ${SANDBOX}`,
  "object-src 'none'",
  "base-uri 'none'",
  `frame-ancestors ${CONSOLE}`,
].join('; ');

/** Applies to the proxy page and, by inheritance, to the app's srcdoc frame (which adds its own, stricter one). */
export const sandboxCsp = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "connect-src 'self'",
  "frame-src 'none'",
  // frame-ancestors is checked against every frame above, so the console that embeds the host is listed too.
  `frame-ancestors ${HOST} ${CONSOLE}`,
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

const headers = (csp: string): Plugin => ({
  name: 'facet-csp',
  configureServer(server) {
    server.middlewares.use((_req, res, next) => {
      res.setHeader('content-security-policy', csp);
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'no-referrer');
      next();
    });
  },
});

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const host = await createServer({
  configFile: false,
  root: here('.'),
  // Each server keeps its own dependency cache: sharing one makes them invalidate each other's (504s).
  cacheDir: here('node_modules/.vite-host'),
  plugins: [headers(hostCsp)],
  server: { host: LISTEN, port: HOST_PORT, strictPort: true, hmr: false, allowedHosts: ALLOWED_HOSTS },
  define: {
    'import.meta.env.VITE_FACET_MCP_URL': JSON.stringify(MCP),
    'import.meta.env.VITE_FACET_MCP_SANDBOX_URL': JSON.stringify(`${SANDBOX}/`),
    'import.meta.env.VITE_FACET_PROXY_URL': JSON.stringify(PROXY),
  },
});
const sandbox = await createServer({
  configFile: false,
  root: here('sandbox'),
  cacheDir: here('node_modules/.vite-sandbox'),
  plugins: [headers(sandboxCsp)],
  server: { host: LISTEN, port: SANDBOX_PORT, strictPort: true, hmr: false, allowedHosts: ALLOWED_HOSTS, fs: { allow: [here('.')] } },
  define: { 'import.meta.env.VITE_FACET_MCP_HOST_ORIGINS': JSON.stringify(HOST) },
});
await host.listen();
await sandbox.listen();
process.stdout.write(`mcp host: ${HOST}  sandbox: ${SANDBOX}  mcp server: ${MCP}\n`);
