// The demo company's existing billing backend, over REST. Facet reaches it through the REST
// BackendAdapter with a service key and the tenant in a header; agents never reach it directly.
import { timingSafeEqual, createHash } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { BackendError, type MockBilling } from '@facet/adapters';

const digest = (s: string) => createHash('sha256').update(s).digest();
const TENANT = /^[a-z][a-z0-9-]{0,39}$/;

export function buildBillingApi(opts: { billing: MockBilling; serviceKey: string; logger?: boolean }): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 64 * 1024 });
  const key = digest(opts.serviceKey);

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'no-store');
  });
  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async () => ({ status: 'ready' }));

  app.register(async (r) => {
    r.addHook('onRequest', async (req, reply) => {
      const m = /^Bearer (.{1,512})$/.exec(req.headers.authorization ?? '');
      if (m?.[1] === undefined || !timingSafeEqual(digest(m[1]), key)) return reply.code(401).send({ error: 'unauthorized' });
      const t = req.headers['x-tenant-id'];
      if (typeof t !== 'string' || !TENANT.test(t)) return reply.code(400).send({ error: 'missing tenant' });
      return undefined;
    });
    const ctx = (req: { headers: Record<string, unknown> }) => ({ tenantId: String(req.headers['x-tenant-id']), userId: String(req.headers['x-user-id'] ?? 'service') });
    const read = async (op: string, params: Record<string, string>, req: { headers: Record<string, unknown> }, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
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
    r.post<{ Params: { id: string }; Body: { amount?: unknown; reason?: unknown } }>('/credit-accounts/:id/grants', {
      schema: { body: { type: 'object', additionalProperties: false, properties: { amount: { type: 'number' }, reason: { type: 'string', maxLength: 200 } }, required: ['amount', 'reason'] } },
    }, async (req, reply) => {
      const res = await opts.billing.execute('issueCredit', { id: req.params.id, amount: req.body.amount, reason: req.body.reason }, ctx(req));
      return reply.code(res.status).send(res.body);
    });
    r.post<{ Params: { id: string }; Body: { amount?: unknown; reason?: unknown } }>('/invoices/:id/refunds', {
      schema: { body: { type: 'object', additionalProperties: false, properties: { amount: { type: 'number' }, reason: { type: 'string', maxLength: 200 } }, required: ['amount'] } },
    }, async (req, reply) => {
      const res = await opts.billing.execute('createRefund', { id: req.params.id, amount: req.body.amount, reason: req.body.reason }, ctx(req));
      return reply.code(res.status).send(res.body);
    });
    r.post('/demo/reset', async () => {
      opts.billing.reset();
      return { ok: true };
    });
  });
  return app;
}
