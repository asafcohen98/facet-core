import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import etag from '@fastify/etag';
import { bearerToken, createKeyRing, DEMO_API_KEYS } from './auth';
import { buildOpenApi, RATE_LIMIT_PER_MINUTE } from './openapi';
import { createRateLimiter } from './rate-limit';
import { ApiError, operations, type Ctx } from './routes';
import { inline } from './schemas';
import { schemasFor, toWire, type Release } from './release';
import { seedAll, type OrgData } from './seed';
import { HalvardStore } from './store';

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

export interface HalvardOptions {
  /** API keys by org id. Defaults to the public demo keys. */
  apiKeys?: Readonly<Record<string, string>>;
  /** Seed data. Defaults to seedAll(now). */
  data?: readonly OrgData[];
  /** Clock, for deterministic tests. */
  clock?: () => number;
  /** Requests per minute per API key. */
  rateLimit?: number;
  /** Which API release to serve: `next` is the scripted contract change of M4b. */
  release?: Release;
  fastify?: FastifyServerOptions;
}

declare module 'fastify' {
  interface FastifyRequest {
    orgId?: string;
  }
}

/** Builds the Halvard mock server. Pure construction: no listening. */
export function buildServer(opts: HalvardOptions = {}): FastifyInstance {
  const clock = opts.clock ?? Date.now;
  const store = new HalvardStore(opts.data ?? seedAll(clock()), clock);
  const keys = createKeyRing(opts.apiKeys ?? DEMO_API_KEYS);
  const limiter = createRateLimiter({ limit: opts.rateLimit ?? RATE_LIMIT_PER_MINUTE, windowMs: 60_000, clock });
  const release = opts.release ?? 'current';
  const table = schemasFor(release);
  const spec = buildOpenApi(release);

  const app = Fastify({ logger: false, bodyLimit: 1_048_576, ...opts.fastify });

  app.addHook('onSend', async (_req, reply) => {
    reply.headers(API_SECURITY_HEADERS);
  });

  app.setErrorHandler((err: FastifyError | ApiError, _req, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err.validation || err.statusCode === 400 || err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply.code(400).send({ error: { code: 'bad_request', message: err.message } });
    }
    if (err.statusCode === 413 || err.statusCode === 415) {
      return reply.code(err.statusCode).send({ error: { code: 'bad_request', message: err.message } });
    }
    reply.log.error(err);
    return reply.code(500).send({ error: { code: 'internal', message: 'internal error' } });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'not_found', message: 'no such route' } }));

  app.register(async (instance) => {
    instance.get('/healthz', async () => ({ status: 'ok', service: SERVICE_NAME }));
    instance.get('/readyz', async () => ({ status: 'ready', service: SERVICE_NAME }));
    instance.get('/openapi.json', async () => spec);
  });

  // Authenticated API: every route below resolves the caller's org from its API key.
  app.register(async (api) => {
    await api.register(etag, { weak: true });

    api.addHook('onRequest', async (req, reply) => {
      const token = bearerToken(req.headers.authorization);
      const orgId = token ? keys.resolve(token) : undefined;
      if (!orgId) {
        reply.header('www-authenticate', 'Bearer realm="halvard"');
        throw new ApiError(401, 'unauthorized', 'missing or invalid API key');
      }
      const rl = limiter.take(orgId);
      reply.headers({
        'x-ratelimit-limit': rl.limit,
        'x-ratelimit-remaining': rl.remaining,
        'x-ratelimit-reset': rl.resetSeconds,
      });
      if (!rl.allowed) {
        reply.header('retry-after', rl.resetSeconds);
        throw new ApiError(429, 'rate_limited', 'rate limit exceeded');
      }
      req.orgId = orgId;
    });

    // Per-org data may be cached by the client, never by shared caches.
    api.addHook('onSend', async (req, reply) => {
      if (req.method === 'GET' && reply.statusCode === 200) reply.header('cache-control', 'private, no-cache');
    });

    for (const op of operations) {
      const params = op.params.filter((p) => p.in === 'path');
      const query = op.params.filter((p) => p.in === 'query');
      api.route({
        method: op.method,
        url: op.path,
        schema: {
          ...(params.length
            ? { params: { type: 'object', required: params.map((p) => p.name), properties: Object.fromEntries(params.map((p) => [p.name, p.schema])) } }
            : {}),
          ...(query.length
            ? { querystring: { type: 'object', additionalProperties: false, properties: Object.fromEntries(query.map((p) => [p.name, p.schema])) } }
            : {}),
          ...(op.body ? { body: inline(op.body.schema, table) as object } : {}),
          response: { [op.ok.status]: inline(op.ok.schema, table) as object },
        },
        // Request bodies are optional in the spec: treat "no body" as an empty object.
        ...(op.body
          ? {
              preValidation: async (req: { body: unknown }) => {
                if (req.body === undefined || req.body === null) req.body = {};
              },
            }
          : {}),
        handler: async (req) => {
          // Set by the onRequest hook; absent only if the hook chain is broken. Fail closed.
          if (!req.orgId) throw new ApiError(401, 'unauthorized', 'missing or invalid API key');
          const ctx: Ctx = { store, orgId: req.orgId };
          return toWire(release, await op.handler(req as Parameters<typeof op.handler>[0], ctx));
        },
      });
    }
  });

  return app;
}
