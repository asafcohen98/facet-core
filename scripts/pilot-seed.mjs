// Puts a few days' worth of ordinary use into a pilot preview, so its console has something to show:
// people at Northwind open the invoices screen from Claude and from the company's own app, run refunds,
// send one for approval, and an agent tries two things the rules refuse. Everything goes through the
// proxy with real tokens from the test IdP (code flow with PKCE), exactly as a company's apps would.
//   IDP=http://127.0.0.1:5190 PROXY=http://127.0.0.1:4300 REDIRECT=https://<admin console>/ node scripts/pilot-seed.mjs
//
// SEED_PROFILE=acme does the same for the Acme reference install (deploy/acme): people sign in to Acme's
// Keycloak (TOKEN_URL, TOKEN_CLIENT_ID, TOKEN_PASSWORD) and work on Acme's customer Northwind.
import { createHash, randomBytes } from 'node:crypto';

const IDP = process.env.IDP ?? 'http://127.0.0.1:5190';
const PROXY = process.env.PROXY ?? 'http://127.0.0.1:4300';
const REDIRECT = process.env.REDIRECT ?? 'http://127.0.0.1:5181/';

const PROFILE = process.env.SEED_PROFILE === 'acme'
  ? { sam: 'sam@acme.example', fiona: 'fiona@acme.example', customer: 'NORTHWIND-12', small: 'ACM-3002', big: 'ACM-3001', direct: 'inv_a_3001' }
  : { sam: 'sam@northwind', fiona: 'fiona@northwind', customer: 'LUMEN-114', small: 'NW-1002', big: 'NW-1001', direct: 'inv_o_1001' };

/** Acme: Keycloak's password grant for the acme-agent client (a test client; people use the console's code flow). */
async function keycloakToken(username) {
  const r = await fetch(process.env.TOKEN_URL ?? '', { method: 'POST', body: new URLSearchParams({ grant_type: 'password', client_id: process.env.TOKEN_CLIENT_ID ?? 'acme-agent', username, password: process.env.TOKEN_PASSWORD ?? '', scope: 'openid' }) });
  const t = await r.json();
  if (typeof t.access_token !== 'string') throw new Error(`no token for ${username}: ${r.status}`);
  return t.access_token;
}

async function tokenFor(sub) {
  if (process.env.SEED_PROFILE === 'acme') return keycloakToken(sub);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const r = await fetch(`${IDP}/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ redirect_uri: REDIRECT, state: 's', code_challenge: challenge, sub }) });
  const code = new URL(r.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const t = await (await fetch(`${IDP}/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: 'cordon-console', code_verifier: verifier }) })).json();
  if (typeof t.access_token !== 'string') throw new Error(`no token for ${sub}`);
  return t.access_token;
}

const call = (token, surface, path, body) => fetch(`${PROXY}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-facet-surface': surface }, body: JSON.stringify(body) });
const render = async (token, surface, widget = 'invoices') => (await (await call(token, surface, '/v1/render', { widget, params: { customer: PROFILE.customer } })).json()).payload;
const capFor = (payload, number) => payload.rows.find((r) => r.values.number === number)?.actions[0]?.capability;

const sam = await tokenFor(PROFILE.sam);
const fiona = await tokenFor(PROFILE.fiona);
for (const surface of ['mcp', 'mcp', 'embed', 'mcp', 'embed']) await render(sam, surface);
await render(fiona, 'embed');
await render(sam, 'mcp', 'credits');

let p = await render(sam, 'mcp');
console.log('refund $20:', (await (await call(sam, 'mcp', '/v1/actions', { capability: capFor(p, PROFILE.small), input: { amount: 20 } })).json()).outcome);
p = await render(sam, 'embed');
console.log('refund $740:', (await (await call(sam, 'embed', '/v1/actions', { capability: capFor(p, PROFILE.big), input: { amount: 740 } })).json()).outcome);
p = await render(sam, 'mcp');
console.log('agent raises an amount:', (await (await call(sam, 'mcp', '/v1/actions', { capability: capFor(p, PROFILE.small), input: { amount: 99999 } })).json()).outcome);
console.log('agent calls the backend directly:', (await (await call(sam, 'mcp', '/v1/actions', { op: 'createRefund', id: PROFILE.direct, amount: 900 })).json()).outcome);
