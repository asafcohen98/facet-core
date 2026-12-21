// Puts a few days' worth of ordinary use into a pilot preview, so its console has something to show:
// people at Orbitly open the invoices screen from Claude and from the company's own app, run refunds,
// send one for approval, and an agent tries two things the rules refuse. Everything goes through the
// proxy with real tokens from the test IdP (code flow with PKCE), exactly as a company's apps would.
//   IDP=http://127.0.0.1:5190 PROXY=http://127.0.0.1:4300 REDIRECT=https://<admin console>/ node scripts/pilot-seed.mjs
import { createHash, randomBytes } from 'node:crypto';

const IDP = process.env.IDP ?? 'http://127.0.0.1:5190';
const PROXY = process.env.PROXY ?? 'http://127.0.0.1:4300';
const REDIRECT = process.env.REDIRECT ?? 'http://127.0.0.1:5181/';

async function tokenFor(sub) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const r = await fetch(`${IDP}/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ redirect_uri: REDIRECT, state: 's', code_challenge: challenge, sub }) });
  const code = new URL(r.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const t = await (await fetch(`${IDP}/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: 'cordon-console', code_verifier: verifier }) })).json();
  if (typeof t.access_token !== 'string') throw new Error(`no token for ${sub}`);
  return t.access_token;
}

const call = (token, surface, path, body) => fetch(`${PROXY}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-facet-surface': surface }, body: JSON.stringify(body) });
const render = async (token, surface, widget = 'invoices') => (await (await call(token, surface, '/v1/render', { widget, params: { customer: 'ACME-114' } })).json()).payload;
const capFor = (payload, number) => payload.rows.find((r) => r.values.number === number)?.actions[0]?.capability;

const sam = await tokenFor('sam@orbitly');
const fiona = await tokenFor('fiona@orbitly');
for (const surface of ['mcp', 'mcp', 'embed', 'mcp', 'embed']) await render(sam, surface);
await render(fiona, 'embed');
await render(sam, 'mcp', 'credits');

let p = await render(sam, 'mcp');
console.log('refund $20:', (await (await call(sam, 'mcp', '/v1/actions', { capability: capFor(p, 'ORB-1002'), input: { amount: 20 } })).json()).outcome);
p = await render(sam, 'embed');
console.log('refund $740:', (await (await call(sam, 'embed', '/v1/actions', { capability: capFor(p, 'ORB-1001'), input: { amount: 740 } })).json()).outcome);
p = await render(sam, 'mcp');
console.log('agent raises an amount:', (await (await call(sam, 'mcp', '/v1/actions', { capability: capFor(p, 'ORB-1002'), input: { amount: 99999 } })).json()).outcome);
console.log('agent calls the backend directly:', (await (await call(sam, 'mcp', '/v1/actions', { op: 'createRefund', id: 'inv_o_1001', amount: 900 })).json()).outcome);
