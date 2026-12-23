// The demo company's existing billing backend, over REST. Cordon reaches it through the REST
// BackendAdapter; agents never reach it directly. It accepts a short-lived token Cordon signs per call
// (tenant, person, agent and log entry inside; checked against Cordon's keys) and, for older setups, a
// static service key with the tenant in a header. Writes carrying an Idempotency-Key run once.
import { timingSafeEqual, createHash } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { BackendError, CREDIT_KINDS, type CordonCaller, type MockBilling } from '@facet/adapters';

const digest = (s: string) => createHash('sha256').update(s).digest();
const TENANT = /^[a-z][a-z0-9-]{0,39}$/;

export interface BillingApiOptions {
  readonly billing: MockBilling;
  /** A static key, for setups that do not sign per call. Leave out to accept only Cordon's tokens. */
  readonly serviceKey?: string;
  /** Checks a Cordon assertion (createCordonAssertionVerifier). */
  readonly cordon?: (token: string) => Promise<CordonCaller>;
  readonly logger?: boolean;
}

const callers = new WeakMap<FastifyRequest, CordonCaller>();

export function buildBillingApi(opts: BillingApiOptions): FastifyInstance {
  if (opts.serviceKey === undefined && opts.cordon === undefined) throw new Error('the billing API needs a service key or a Cordon verifier');
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 64 * 1024 });
  const key = opts.serviceKey === undefined ? undefined : digest(opts.serviceKey);
  /** Results of writes by (tenant, Idempotency-Key): a repeat gets the first answer and runs nothing. */
  const done = new Map<string, { status: number; body: unknown }>();

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'no-store');
  });
  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async () => ({ status: 'ready' }));

  app.register(async (r) => {
    r.addHook('onRequest', async (req, reply) => {
      const m = /^Bearer (.{1,4096})$/.exec(req.headers.authorization ?? '');
      const bearer = m?.[1];
      if (bearer === undefined) return reply.code(401).send({ error: 'unauthorized' });
      if (opts.cordon !== undefined && bearer.split('.').length === 3) {
        let caller: CordonCaller;
        try {
          caller = await opts.cordon(bearer);
        } catch {
          return reply.code(401).send({ error: 'unauthorized' });
        }
        // The tenant comes from the signed token; a header that says otherwise is refused, not believed.
        const claimed = req.headers['x-tenant-id'];
        if (!TENANT.test(caller.tenantId) || (claimed !== undefined && claimed !== caller.tenantId)) return reply.code(403).send({ error: 'tenant mismatch' });
        callers.set(req, caller);
        return undefined;
      }
      if (key === undefined || !timingSafeEqual(digest(bearer), key)) return reply.code(401).send({ error: 'unauthorized' });
      const t = req.headers['x-tenant-id'];
      if (typeof t !== 'string' || !TENANT.test(t)) return reply.code(400).send({ error: 'missing tenant' });
      return undefined;
    });
    const ctx = (req: FastifyRequest) => {
      const c = callers.get(req);
      return c !== undefined ? { tenantId: c.tenantId, userId: c.userId } : { tenantId: String(req.headers['x-tenant-id']), userId: String(req.headers['x-user-id'] ?? 'service') };
    };
    /** Runs a write once per Idempotency-Key and tenant; a repeat gets the first answer. */
    const once = async (req: FastifyRequest, run: () => Promise<{ status: number; body: unknown }>) => {
      const k = req.headers['idempotency-key'];
      if (typeof k !== 'string' || k === '' || k.length > 200) return run();
      const id = `${ctx(req).tenantId}\u0000${k}`;
      const prev = done.get(id);
      if (prev !== undefined) return { ...prev, replayed: true };
      const res = await run();
      done.set(id, res);
      if (done.size > 10_000) done.delete(done.keys().next().value as string);
      return res;
    };
    const read = async (op: string, params: Record<string, string>, req: FastifyRequest, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
      try {
        return await opts.billing.read(op, params, ctx(req));
      } catch (e) {
        if (e instanceof BackendError && e.code === 'not_found') return reply.code(404).send({ error: e.message });
        throw e;
      }
    };
    r.get<{ Querystring: { customer?: string } }>('/invoices', async (req, reply) => read('listInvoices', req.query.customer === undefined ? {} : { customer: String(req.query.customer) }, req, reply));
    r.get<{ Params: { id: string } }>('/invoices/:id', async (req, reply) => read('getInvoice', { id: req.params.id }, req, reply));
    r.get<{ Params: { id: string }; Querystring: { amount?: string } }>('/invoices/:id/refund-check', async (req, reply) =>
      read('checkRefundVelocity', { id: req.params.id, ...(req.query.amount === undefined ? {} : { amount: String(req.query.amount) }) }, req, reply));
    r.get<{ Params: { customer: string } }>('/customers/:customer/credits', async (req, reply) => read('getCredits', { customer: req.params.customer }, req, reply));
    r.get<{ Params: { id: string } }>('/credit-accounts/:id', async (req, reply) => read('getCreditAccount', { id: req.params.id }, req, reply));
    r.post<{ Params: { id: string }; Body: { amount?: unknown; reason?: unknown; kind?: unknown; notify_customer?: unknown } }>('/credit-accounts/:id/grants', {
      schema: { body: { type: 'object', additionalProperties: false, properties: { amount: { type: 'number' }, reason: { type: 'string', maxLength: 200 }, kind: { type: 'string', enum: [...CREDIT_KINDS] }, notify_customer: { type: 'boolean' } }, required: ['amount', 'reason'] } },
    }, async (req, reply) => {
      const res = await once(req, () => opts.billing.execute('issueCredit', { id: req.params.id, amount: req.body.amount, reason: req.body.reason, ...(req.body.kind === undefined ? {} : { kind: req.body.kind }), ...(req.body.notify_customer === undefined ? {} : { notify_customer: req.body.notify_customer }) }, ctx(req)));
      if ('replayed' in res) reply.header('idempotent-replayed', 'true');
      return reply.code(res.status).send(res.body);
    });
    r.post<{ Params: { id: string }; Body: { amount?: unknown; reason?: unknown } }>('/invoices/:id/refunds', {
      schema: { body: { type: 'object', additionalProperties: false, properties: { amount: { type: 'number' }, reason: { type: 'string', maxLength: 200 } }, required: ['amount'] } },
    }, async (req, reply) => {
      const res = await once(req, () => opts.billing.execute('createRefund', { id: req.params.id, amount: req.body.amount, reason: req.body.reason }, ctx(req)));
      if ('replayed' in res) reply.header('idempotent-replayed', 'true');
      return reply.code(res.status).send(res.body);
    });
    r.post('/demo/reset', async () => {
      opts.billing.reset();
      done.clear();
      return { ok: true };
    });
  });
  return app;
}
