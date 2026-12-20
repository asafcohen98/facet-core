// Test helpers: fetch() into a Fastify app without sockets, and an MCP client over it.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { FastifyInstance } from 'fastify';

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
    return new Response(nullBody ? null : new Uint8Array(res.rawPayload), { status: res.statusCode, headers: out });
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
