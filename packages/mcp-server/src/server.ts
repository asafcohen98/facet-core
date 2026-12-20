import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import cors from '@fastify/cors';
import { createMcpHandler, type AuthInfo } from '@modelcontextprotocol/server';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import type { Identity } from './gateway';
import { bearer, type Authenticate } from './identity';
import { createFacetMcpServer, type FacetMcpDeps } from './mcp';

export const API_SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'cross-origin-resource-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
} as const;

export const SERVICE_NAME = 'mcp-server';
export const MCP_PATH = '/mcp';

export interface McpEndpointOptions {
  readonly deps: FacetMcpDeps;
  readonly authenticate: Authenticate;
  /** Browser origins allowed to call /mcp (web hosts). Requests without an Origin header are not browsers. */
  readonly allowedOrigins: readonly string[];
}

const IDENTITY = 'facet.identity';

function identityOf(auth: AuthInfo | undefined): Identity {
  const who = auth?.extra?.[IDENTITY] as Identity | undefined;
  // Unreachable: the route authenticates before the handler runs.
  if (who === undefined) throw new Error('unauthenticated MCP request');
  return who;
}

/** Fastify request → web Request for the SDK's fetch-shaped handler (the body is already parsed). */
function toWebRequest(req: FastifyRequest): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || k === 'content-length' || k === 'connection' || k === 'transfer-encoding') continue;
    for (const x of Array.isArray(v) ? v : [v]) headers.append(k, x);
  }
  const hasBody = req.method === 'POST' && req.body !== undefined;
  return new Request(`http://${req.hostname}${req.url}`, { method: req.method, headers, ...(hasBody ? { body: JSON.stringify(req.body) } : {}) });
}

async function sendWeb(reply: FastifyReply, res: Response): Promise<FastifyReply> {
  reply.code(res.status);
  res.headers.forEach((v, k) => {
    if (k !== 'content-length') reply.header(k, v);
  });
  if (res.body === null) return reply.send();
  return reply.send(Readable.fromWeb(res.body as unknown as NodeReadableStream));
}

/** Builds the mcp-server server. Pure construction: no listening, no I/O. */
export function buildServer(opts: FastifyServerOptions = {}, mcp?: McpEndpointOptions): FastifyInstance {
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
    if (mcp === undefined) return;

    const allowed = new Set(mcp.allowedOrigins);
    await instance.register(cors, {
      origin: (origin, cb) => cb(null, origin !== undefined && allowed.has(origin)),
      methods: ['GET', 'POST', 'DELETE'],
      allowedHeaders: ['authorization', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'],
      exposedHeaders: ['mcp-session-id', 'mcp-protocol-version', 'www-authenticate'],
      maxAge: 600,
    });

    // A fresh MCP server per request, for the person the bearer token names (stateless: any instance
    // can answer any request).
    const handler = createMcpHandler((ctx) => createFacetMcpServer(mcp.deps, identityOf(ctx.authInfo)), {
      onerror: (e) => instance.log.warn({ err: e.message }, 'mcp request failed'),
      logger: { warn: (...a: unknown[]) => instance.log.warn(String(a[0])) },
    });

    const serve = async (req: FastifyRequest, reply: FastifyReply) => {
      const origin = req.headers.origin;
      // DNS-rebinding and cross-site protection: a browser may call only from an allowed origin.
      if (origin !== undefined && !allowed.has(origin)) return reply.code(403).send({ error: 'origin_not_allowed' });
      const token = bearer(req.headers.authorization);
      const who = mcp.authenticate(token);
      if (who === undefined) {
        return reply.code(401).header('www-authenticate', 'Bearer realm="facet-mcp"').send({ error: 'unauthenticated' });
      }
      const authInfo: AuthInfo = { token: token ?? '', clientId: who.userId, scopes: [], extra: { [IDENTITY]: who } };
      const res = await handler.fetch(toWebRequest(req), { authInfo, ...(req.body === undefined ? {} : { parsedBody: req.body }) });
      return sendWeb(reply, res);
    };
    instance.post(MCP_PATH, serve);
    instance.get(MCP_PATH, serve);
    instance.delete(MCP_PATH, serve);
    instance.addHook('onClose', async () => handler.close());
  });

  return app;
}
