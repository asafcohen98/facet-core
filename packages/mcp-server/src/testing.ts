// Test helpers: fetch() into a Fastify app without sockets, an MCP client over it, and an MCP server
// wired to a test gateway. Used by this package's tests and the tenant-escape suite.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { FastifyInstance } from 'fastify';
import { elementsOf } from './catalog';
import { REPO_ROOT } from './config';
import { FacetGateway, type Identity } from './gateway';
import { tokenAuthenticator } from './identity';
import { CONFIG_SLOT, appHtmlFor, loadCatalog } from './load';
import { buildServer } from './server';

export function injectFetch(app: FastifyInstance): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => {
      headers[k] = v;
    });
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
    const res = await app.inject({
      method: req.method as 'GET',
      url: `${url.pathname}${url.search}`,
      headers,
      ...(body === undefined || body === '' ? {} : { payload: body }),
    });
    const out = new Headers();
    for (const [k, v] of Object.entries(res.headers)) {
      if (v === undefined) continue;
      for (const x of Array.isArray(v) ? v : [String(v)]) out.append(k, x);
    }
    const nullBody = [101, 204, 205, 304].includes(res.statusCode);
    return new Response(nullBody ? null : res.rawPayload, { status: res.statusCode, headers: out });
  }) as typeof fetch;
}

/** An MCP client connected to an MCP server app as the person `token` names (tests only). */
export async function connectTestClient(app: FastifyInstance, token: string): Promise<Client> {
  const client = new Client({ name: 'facet-test-host', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://mcp.test/mcp'), {
    fetch: injectFetch(app),
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  return client;
}

/** The MCP server in front of a (test) gateway app, with the given people. No socket, no built app needed. */
export function buildTestMcpServer(gatewayApp: FastifyInstance, vendorKey: string, users: Readonly<Record<string, Identity>>): FastifyInstance {
  const catalog = loadCatalog(REPO_ROOT, ['halvard']);
  return buildServer({}, {
    deps: {
      catalog,
      gateway: new FacetGateway({ url: 'http://gateway.test', vendorKey, elements: elementsOf(catalog), fetch: injectFetch(gatewayApp) }),
      appHtml: appHtmlFor(`<!doctype html><html><head>${CONFIG_SLOT}</head><body><div id="root"></div></body></html>`),
    },
    authenticate: tokenAuthenticator(users),
    allowedOrigins: [],
  });
}
