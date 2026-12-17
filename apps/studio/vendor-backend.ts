// Development stand-in for the vendor's own backend. A real vendor app signs its user in, decides
// which elements that user gets, and exchanges its Facet vendor key for a short-lived element session
// on its server. This plugin does the same inside the Vite dev and preview servers, so the vendor key
// stays in this Node process and the browser only ever sees the scoped session token (principle 2).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

const GATEWAY = process.env.FACET_GATEWAY_URL ?? 'http://127.0.0.1:4000';
const VENDOR_KEY = process.env.FACET_VENDOR_KEY ?? 'fct_sk_demo_halvard_local_only';
/** The demo customer organisations, as seeded by the gateway in development. */
const ACME = { id: process.env.FACET_DEMO_TENANT ?? 'aceb0000-0000-4000-8000-000000000001', name: 'Acme Bank', plan: 'Enterprise' };
const BOREALIS = { id: process.env.FACET_DEMO_TENANT_STANDARD ?? 'b0ea0000-0000-4000-8000-000000000002', name: 'Borealis Credit Union', plan: 'Standard' };

/**
 * The vendor's own users, the customer each belongs to, and their role. Roles and plans are the
 * vendor's; the element manifests (config/manifests/) give them meaning.
 */
const PERSONAS = {
  analyst: { user: { id: 'ana.analyst', role: 'analyst' }, org: ACME },
  'soc-lead': { user: { id: 'sam.soc-lead', role: 'soc-lead' }, org: ACME },
  partner: { user: { id: 'max.partner', role: 'mssp-partner' }, org: ACME },
  'standard-lead': { user: { id: 'bea.soc-lead', role: 'soc-lead' }, org: BOREALIS },
} as const;
const ELEMENTS = ['halvard.alerts', 'halvard.hosts', 'halvard.users', 'halvard.vulnerabilities', 'facet.approvals', 'facet.audit'];

export const SESSION_PATH = '/api/facet-session';

async function readJson(req: IncomingMessage, max = 1024): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > max) throw new Error('too large');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // POST with a JSON body: a cross-site page cannot send this without a CORS preflight, which fails.
  if (req.method !== 'POST' || !(req.headers['content-type'] ?? '').startsWith('application/json')) {
    send(res, 405, { error: 'POST application/json only' });
    return;
  }
  let as: unknown;
  try {
    as = (await readJson(req) as { as?: unknown }).as;
  } catch {
    send(res, 400, { error: 'bad request' });
    return;
  }
  if (typeof as !== 'string' || !Object.hasOwn(PERSONAS, as)) {
    send(res, 400, { error: 'unknown persona' });
    return;
  }
  const { user, org } = PERSONAS[as as keyof typeof PERSONAS];
  try {
    const r = await fetch(`${GATEWAY}/v1/sessions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${VENDOR_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: org.id, user, elements: ELEMENTS, surface: 'web' }),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await r.json()) as { token?: string; expiresAt?: string };
    if (r.status !== 201 || typeof body.token !== 'string') {
      send(res, 502, { error: 'the gateway refused the session' });
      return;
    }
    send(res, 200, { token: body.token, expiresAt: body.expiresAt, user, org: { name: org.name, plan: org.plan }, gateway: GATEWAY });
  } catch {
    send(res, 503, { error: 'the gateway is not reachable' });
  }
}

export function vendorBackend(): Plugin {
  const mount = (middlewares: { use: (path: string, fn: (req: IncomingMessage, res: ServerResponse) => void) => void }) => {
    middlewares.use(SESSION_PATH, (req, res) => { void handle(req, res); });
  };
  return {
    name: 'facet-demo-vendor-backend',
    configureServer: (server) => mount(server.middlewares),
    configurePreviewServer: (server) => mount(server.middlewares),
  };
}
