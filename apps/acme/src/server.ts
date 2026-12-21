// Acme's side of a Cordon install, as one server. Acme sells Acme Billing to companies such as Northwind
// Traders and Globex, and runs Cordon between its product and their people and agents. Here: Acme
// Billing's API (the backend Cordon calls), its sign-in (Cordon trusts its tokens), its policy and flag
// endpoints (Cordon asks them before every screen and action), and the billing app each customer's people
// use, with Cordon's panels embedded. Nothing here holds an access rule for the panels.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, jwtVerify, type JWK, type JWTVerifyGetKey } from 'jose';
import { createCordonAssertionVerifier, createMockBilling } from '@facet/adapters';
import { buildBillingApi } from '@facet-app/billing-api';
import { registerIdp, type IdpClient } from './idp';

/** Acme's own grants: which role may do what. Cordon asks; Acme answers. Change a line, the next screen follows. */
export type Grants = Readonly<Record<string, readonly string[]>>;
export const ACME_GRANTS: Grants = {
  viewer: ['invoices:read'],
  support: ['invoices:read', 'refunds:create', 'credits:read', 'credits:issue'],
  finance_manager: ['invoices:read', 'refunds:create', 'credits:read', 'credits:issue', 'cordon:audit.read'],
  cordon_admin: ['cordon:manifest.propose', 'cordon:manifest.approve', 'cordon:audit.read', 'cordon:audit.read.all'],
};

export const ACME_FLAGS: Readonly<Record<string, boolean>> = { refunds_v2: true, credits_panel: true };

/** Acme Billing's customers, as Cordon's tenants, and Acme itself (whose people only run Cordon). */
export const ACME_CUSTOMERS: Readonly<Record<string, string>> = { northwind: 'Northwind Traders', globex: 'Globex' };
const ACME_OWN = 'acme';

export interface AcmeOptions {
  /** Acme's public address, e.g. https://acme.example.com. */
  readonly publicUrl: string;
  /** Where Cordon's console runs, so its admin sign-in can come back there. */
  readonly cordonConsoleUrl?: string;
  /** Where Cordon's proxy answers, for the portal's embedded panels. */
  readonly cordonUrl: string;
  readonly password: string;
  readonly idpPrivateJwk?: JWK;
  /** A static key Cordon may present to the billing API. Leave out to accept only Cordon's signed tokens. */
  readonly billingKey?: string;
  /** Accept Cordon's short-lived signed token per call, checked against these keys (Cordon's JWKS). */
  readonly cordonAssertions?: { readonly keys: JWTVerifyGetKey; readonly issuer: string; readonly audience: string };
  /** Cordon signs policy questions with this (X-Cordon-Signature). */
  readonly policySecret: string;
  /** Cordon sends this as a bearer token when it asks for a flag. */
  readonly flagsToken: string;
  /** Flags Acme has switched off. */
  readonly flagsOff?: readonly string[];
  /** The built portal (dist/). */
  readonly portalDir?: string;
  /** Cordon's OAuth broker, as a confidential client of Acme's sign-in (for people who use Cordon from Claude). */
  readonly broker?: { readonly url: string; readonly secret: string };
  /** Cordon's change hook secret: when Acme's staff flip a switch, Acme tells Cordon, and open screens follow. */
  readonly changesSecret?: string;
  /** Sends the change notice (tests replace it). */
  readonly fetch?: typeof fetch;
  readonly logger?: boolean;
}

const digest = (s: string) => createHash('sha256').update(s).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/** The answer to Cordon's policy question { subject: { roles }, tenantId, action }. */
export function decide(body: unknown, grants: Grants = ACME_GRANTS): { allow: boolean; reason?: string; ruleCode?: string } {
  const b = body as { subject?: { roles?: unknown }; tenantId?: unknown; action?: unknown } | null;
  const roles = Array.isArray(b?.subject?.roles) ? b.subject.roles.filter((r): r is string => typeof r === 'string') : [];
  const action = typeof b?.action === 'string' ? b.action : '';
  const tenant = typeof b?.tenantId === 'string' ? b.tenantId : '';
  if (tenant !== ACME_OWN && !Object.hasOwn(ACME_CUSTOMERS, tenant)) return { allow: false, reason: 'Acme answers only for Acme Billing customers.', ruleCode: 'acme.tenant' };
  // Acme's own people run Cordon; they do not work in a customer's billing.
  if (tenant === ACME_OWN && !action.startsWith('cordon:')) return { allow: false, reason: 'Acme staff do not act in a customer\'s billing.', ruleCode: 'acme.staff' };
  const role = roles.find((r) => grants[r]?.includes(action) === true);
  return role === undefined
    ? { allow: false, reason: `No Acme role you hold grants ${action}.`, ruleCode: 'acme.no-grant' }
    : { allow: true, ruleCode: `acme.grant.${role}` };
}

const TYPES: Readonly<Record<string, string>> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };

export async function buildAcme(o: AcmeOptions): Promise<FastifyInstance> {
  const publicUrl = o.publicUrl.replace(/\/$/, '');
  const app = buildBillingApi({
    billing: createMockBilling(), logger: o.logger ?? false,
    ...(o.billingKey === undefined ? {} : { serviceKey: o.billingKey }),
    ...(o.cordonAssertions === undefined ? {} : { cordon: createCordonAssertionVerifier(o.cordonAssertions) }),
  });
  const clients: IdpClient[] = [
    { clientId: 'acme-portal', redirects: [`${publicUrl}/`] },
    ...(o.cordonConsoleUrl === undefined ? [] : [{ clientId: 'cordon-console', redirects: [`${o.cordonConsoleUrl.replace(/\/$/, '')}/`] }]),
    { clientId: 'acme-agent', redirects: [], passwordGrant: true },
    ...(o.broker === undefined ? [] : [{ clientId: 'cordon-broker', redirects: [`${o.broker.url.replace(/\/$/, '')}/callback`], secret: o.broker.secret }]),
  ];
  const issuer = `${publicUrl}/idp`;
  const { jwks } = await registerIdp(app, { issuer, password: o.password, clients, ...(o.idpPrivateJwk === undefined ? {} : { privateJwk: o.idpPrivateJwk }) });

  // What Acme's staff can change while customers' screens are open: each customer's flags, and whether
  // support may refund. These are Acme's own systems; Cordon only reads them, and hears that they changed.
  const flagState: Record<string, Record<string, boolean>> = Object.fromEntries(Object.keys(ACME_CUSTOMERS).map((t) => [t, Object.fromEntries(Object.entries(ACME_FLAGS).map(([k, v]) => [k, v && !(o.flagsOff ?? []).includes(k)]))]));
  const grants: Record<string, string[]> = Object.fromEntries(Object.entries(ACME_GRANTS).map(([r, g]) => [r, [...g]]));
  const keys = createLocalJWKSet(jwks);
  const tell = async (reason: 'flags' | 'policy', tenant: string) => {
    if (o.changesSecret === undefined) return false;
    try {
      const r = await (o.fetch ?? fetch)(new URL('/v1/changes', o.cordonUrl), { method: 'POST', headers: { authorization: `Bearer ${o.changesSecret}`, 'content-type': 'application/json' }, body: JSON.stringify({ reason, tenant }), signal: AbortSignal.timeout(5000) });
      return r.ok;
    } catch {
      return false;
    }
  };
  const settings = () => ({
    customers: Object.entries(ACME_CUSTOMERS).map(([id, name]) => ({ id, name, flags: flagState[id] ?? {} })),
    supportRefunds: grants.support?.includes('refunds:create') === true,
  });

  // Acme's staff switch things for their customers. Only Acme's own Cordon admins, with an Acme token.
  await app.register(async (r) => {
    r.addHook('onRequest', async (req, reply) => {
      const h = req.headers.authorization;
      const token = typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : undefined;
      try {
        if (token === undefined) throw new Error('no token');
        const { payload } = await jwtVerify(token, keys, { issuer, audience: 'cordon' });
        const roles = Array.isArray(payload.roles) ? payload.roles : [];
        if (payload.tid !== ACME_OWN || !roles.includes('cordon_admin')) return await reply.code(403).send({ error: 'Only Acme\'s own admins change these settings.' });
      } catch {
        return await reply.code(401).send({ error: 'Sign in again.' });
      }
    });
    r.get('/acme-admin/settings', async () => settings());
    r.post<{ Body: { tenant: string; flag: string; value: boolean } }>('/acme-admin/flags', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['tenant', 'flag', 'value'], properties: { tenant: { type: 'string', maxLength: 64 }, flag: { type: 'string', maxLength: 64 }, value: { type: 'boolean' } } } },
    }, async (req, reply) => {
      const t = flagState[req.body.tenant];
      if (t === undefined || !Object.hasOwn(t, req.body.flag)) return reply.code(404).send({ error: 'No such customer or flag.' });
      t[req.body.flag] = req.body.value;
      return { ...settings(), told: await tell('flags', req.body.tenant) };
    });
    r.post<{ Body: { value: boolean } }>('/acme-admin/support-refunds', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['value'], properties: { value: { type: 'boolean' } } } },
    }, async (req) => {
      const s = (grants.support ??= []);
      const has = s.includes('refunds:create');
      if (req.body.value && !has) s.push('refunds:create');
      if (!req.body.value && has) s.splice(s.indexOf('refunds:create'), 1);
      const told = await Promise.all(Object.keys(ACME_CUSTOMERS).map((t) => tell('policy', t)));
      return { ...settings(), told: told.every(Boolean) };
    });
  });

  // Cordon's questions, signed or with a token, read as raw text so the signature covers the exact bytes.
  await app.register(async (r) => {
    r.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 32_768 }, (_req, body, done) => done(null, body));
    r.post('/cordon/policy', async (req, reply) => {
      const raw = String(req.body ?? '');
      const sig = req.headers['x-cordon-signature'];
      const want = `sha256=${createHmac('sha256', o.policySecret).update(raw).digest('hex')}`;
      if (typeof sig !== 'string' || !same(sig, want)) return reply.code(401).send({ error: 'bad signature' });
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reply.code(400).send({ error: 'not JSON' });
      }
      return decide(body, grants);
    });
    r.post('/cordon/flags', async (req, reply) => {
      if (!same(req.headers.authorization ?? '', `Bearer ${o.flagsToken}`)) return reply.code(401).send({ error: 'unauthorized' });
      let body: { key?: unknown; context?: { tenantId?: unknown } };
      try {
        body = JSON.parse(String(req.body ?? '')) as typeof body;
      } catch {
        return reply.code(400).send({ error: 'not JSON' });
      }
      const key = typeof body.key === 'string' ? body.key : '';
      const t = typeof body.context?.tenantId === 'string' ? body.context.tenantId : '';
      const on = Object.hasOwn(flagState, t) && flagState[t]?.[key] === true;
      return { value: on };
    });
  });

  // The billing desk. Its settings: where Acme's sign-in and Cordon are.
  const config = JSON.stringify({ issuer: `${publicUrl}/idp`, clientId: 'acme-portal', cordonUrl: o.cordonUrl, cordonConsoleUrl: o.cordonConsoleUrl ?? '' });
  app.get('/acme-config.json', async (_req, reply) => reply.header('cache-control', 'no-store').type('application/json').send(config));
  const dir = o.portalDir;
  app.setNotFoundHandler(async (req, reply) => {
    if (dir === undefined || (req.method !== 'GET' && req.method !== 'HEAD')) return reply.code(404).send({ error: 'not found' });
    let path: string;
    try {
      path = decodeURIComponent(req.url.split('?')[0] ?? '/');
    } catch {
      return reply.code(404).send({ error: 'not found' });
    }
    const root = normalize(dir.endsWith(sep) ? dir : dir + sep);
    const file = normalize(join(dir, path === '/' ? 'index.html' : path));
    if (!file.startsWith(root) || path.includes('\0')) return reply.code(404).send({ error: 'not found' });
    const ext = extname(file);
    reply.header('x-content-type-options', 'nosniff');
    try {
      const body = await readFile(file);
      if (ext === '.html') reply.header('x-frame-options', 'DENY').header('cache-control', 'no-cache');
      else reply.header('cache-control', 'public, max-age=31536000, immutable');
      return reply.type(TYPES[ext] ?? 'application/octet-stream').send(body);
    } catch {
      if (ext !== '') return reply.code(404).send({ error: 'not found' });
      return reply.header('x-frame-options', 'DENY').header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(await readFile(join(dir, 'index.html')));
    }
  });
  return app;
}
