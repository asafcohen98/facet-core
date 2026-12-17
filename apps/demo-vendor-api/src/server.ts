import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';

export const API_SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'cross-origin-resource-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
} as const;

export const SERVICE_NAME = 'demo-vendor-api';

/** Builds the demo-vendor-api server. Pure construction: no listening, no I/O. */
export function buildServer(opts: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: false,
    bodyLimit: 1_048_576,
    ...opts,
  });

  // Baseline headers for a JSON API that is never meant to be framed, sniffed or cached.
  app.addHook('onSend', async (_req, reply) => {
    reply.headers(API_SECURITY_HEADERS);
  });

  // Routes live inside a plugin so hooks added by callers before ready()
  // (e.g. the tenant-escape route inventory) see every route.
  app.register(async (instance) => {
    instance.get('/healthz', async () => ({ status: 'ok', service: SERVICE_NAME }));
    instance.get('/readyz', async () => ({ status: 'ready', service: SERVICE_NAME }));
  });

  return app;
}
