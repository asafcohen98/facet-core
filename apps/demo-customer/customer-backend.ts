// Development stand-in for Acme Bank's backend. Acme's own sign-in decides who the user is; the backend
// then gets a short-lived Facet element session for that user and hands only that to the browser.
// In production this hop goes through Halvard's backend (Acme holds a Halvard customer key; Halvard
// holds its Facet vendor key). The POC collapses the two: the vendor key stays in this Node process
// and never reaches the page (principle 2).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

const GATEWAY = process.env.FACET_GATEWAY_URL ?? 'http://127.0.0.1:4000';
const VENDOR_KEY = process.env.FACET_VENDOR_KEY ?? 'fct_sk_demo_halvard_local_only';
const ACME = process.env.FACET_DEMO_TENANT ?? 'aceb0000-0000-4000-8000-000000000001';

/** Acme Bank's signed-in users (a dev switch stands in for Acme's login). */
export const USERS = {
  analyst: { id: 'ana.analyst', role: 'analyst', name: 'Ana (SOC analyst)' },
  'soc-lead': { id: 'sam.soc-lead', role: 'soc-lead', name: 'Sam (SOC lead)' },
} as const;
const ELEMENTS = ['halvard.hosts', 'halvard.alerts', 'facet.approvals'];

export const SESSION_PATH = '/acme/facet-session';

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

export async function handleSession(req: IncomingMessage, res: ServerResponse, fetchFn: typeof fetch = fetch): Promise<void> {
  // POST with a JSON body: a cross-site page cannot send this without a CORS preflight, which fails.
  if (req.method !== 'POST' || !(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 405, { error: 'POST application/json only' });
  let as: unknown;
  try {
    as = ((await readJson(req)) as { as?: unknown }).as;
  } catch {
    return send(res, 400, { error: 'bad request' });
  }
  if (typeof as !== 'string' || !Object.hasOwn(USERS, as)) return send(res, 400, { error: 'unknown user' });
  const { id, role } = USERS[as as keyof typeof USERS];
  try {
    const r = await fetchFn(`${GATEWAY}/v1/sessions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${VENDOR_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: ACME, user: { id, role }, elements: ELEMENTS, surface: 'web' }),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await r.json()) as { token?: unknown; expiresAt?: unknown };
    if (r.status !== 201 || typeof body.token !== 'string') return send(res, 502, { error: 'the gateway refused the session' });
    // Only the scoped element session leaves this process.
    send(res, 200, { token: body.token, expiresAt: body.expiresAt, gateway: GATEWAY });
  } catch {
    send(res, 503, { error: 'the gateway is not reachable' });
  }
}

export function customerBackend(): Plugin {
  // Hooks must return nothing: a returned function would be treated as a post-middleware hook.
  const mount = (m: { use: (path: string, fn: (req: IncomingMessage, res: ServerResponse) => void) => unknown }): void => {
    m.use(SESSION_PATH, (req, res) => void handleSession(req, res));
  };
  return {
    name: 'acme-demo-backend',
    configureServer: (s) => { mount(s.middlewares); },
    configurePreviewServer: (s) => { mount(s.middlewares); },
  };
}
