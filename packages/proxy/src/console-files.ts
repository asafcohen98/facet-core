// Serves the built console from the proxy, so one container (or one serverless function) is the whole
// control plane: the console at /, the API under /v1. Only paths that no API route answers come here.
//   CORDON_CONSOLE_DIR          the console's build (apps/console/dist)
//   CORDON_PUBLIC_URL           this address, as browsers reach it (the console calls the API there)
//   CORDON_OIDC_ISSUER          the company's IdP, for admin sign-in (the same issuer the proxy trusts)
//   CORDON_CONSOLE_CLIENT_ID    the public client the IdP knows the console by
//   CORDON_CONSOLE_SCOPE        optional scope for the console's sign-in
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

type Env = Readonly<Record<string, string | undefined>>;

/** What the console reads at /cordon-config.json: addresses and the public client id, never a secret. */
export function consoleConfig(env: Env): Record<string, string> {
  return {
    proxyUrl: env.CORDON_PUBLIC_URL ?? '',
    oidcIssuer: env.CORDON_CONSOLE_OIDC_ISSUER ?? env.CORDON_OIDC_ISSUER ?? '',
    oidcClientId: env.CORDON_CONSOLE_CLIENT_ID ?? '',
    oidcScope: env.CORDON_CONSOLE_SCOPE ?? '',
    oidcToken: env.CORDON_CONSOLE_TOKEN ?? '',
  };
}

const originOf = (u: string | undefined) => {
  if (u === undefined || u === '') return undefined;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The console's own page policy: its script and style from this address only, calls to Cordon and to the
 * sign-in provider, never framed. The proxy's API answers keep their stricter default-src 'none'.
 */
export function consoleCsp(env: Env): string {
  const c = consoleConfig(env);
  // CORDON_CONSOLE_CONNECT: more origins, space-separated, for an IdP whose token or key endpoints sit on another host.
  const extra = (env.CORDON_CONSOLE_CONNECT ?? '').split(/\s+/);
  const connect = [...new Set([c.proxyUrl, c.oidcIssuer, ...extra].map(originOf).filter((o): o is string => o !== undefined))];
  return [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
    `connect-src 'self'${connect.map((o) => ` ${o}`).join('')}`, "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
}

/** The file a request path names inside the build, or undefined when it would leave it. */
export function resolveConsolePath(dir: string, urlPath: string): string | undefined {
  let path: string;
  try {
    path = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  } catch {
    return undefined;
  }
  if (path.includes('\0')) return undefined;
  const full = normalize(join(dir, path === '/' ? 'index.html' : path));
  const root = normalize(dir.endsWith(sep) ? dir : dir + sep);
  return full.startsWith(root) ? full : undefined;
}

export function serveConsole(app: FastifyInstance, dir: string, env: Env): void {
  const config = JSON.stringify(consoleConfig(env));
  const csp = consoleCsp(env);
  app.setNotFoundHandler(async (req, reply) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply.code(404).send({ error: 'not found' });
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer').header('content-security-policy', csp);
    if (req.url.split('?')[0] === '/cordon-config.json') return reply.header('cache-control', 'no-store').type('application/json').send(config);
    const file = resolveConsolePath(dir, req.url);
    if (file === undefined) return reply.code(404).send({ error: 'not found' });
    const ext = extname(file);
    try {
      const body = await readFile(file);
      reply.header('cache-control', file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      if (ext === '.html') reply.header('x-frame-options', 'DENY');
      return reply.type(TYPES[ext] ?? 'application/octet-stream').send(body);
    } catch {
      // A page route of the single-page app: send the app; a missing file with an extension is a 404.
      if (ext !== '') return reply.code(404).send({ error: 'not found' });
      const index = await readFile(join(dir, 'index.html'));
      return reply.header('cache-control', 'no-cache').header('x-frame-options', 'DENY').type(TYPES['.html'] ?? 'text/html').send(index);
    }
  });
}
