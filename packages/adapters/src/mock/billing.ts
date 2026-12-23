// The demo company's billing backend, in memory: customers, invoices, refunds, account credits, per
// tenant. It enforces its own business rules (no refund above what is refundable), as a real backend
// would. Served over REST by apps/billing-api; used directly as a BackendAdapter in tests.
import { BackendError, type BackendAdapter, type BackendContext } from '../types';

export interface Invoice {
  id: string;
  number: string;
  customer: string;
  contact_email: string;
  card_last4: string;
  amount_paid: number;
  refunded: number;
  refundable: number;
  status: 'paid' | 'partially_refunded' | 'refunded';
  issued_on: string;
  internal_note: string;
}

export interface Refund {
  id: string;
  invoice: string;
  amount: number;
  reason: string;
  by: string;
  at: string;
}

export interface CreditGrant {
  id: string;
  customer: string;
  amount: number;
  reason: string;
  /** Why the credit is given: goodwill, outage or billing_error. */
  kind: CreditKind;
  /** Whether the customer is emailed about it. */
  notifyCustomer: boolean;
  by: string;
  at: string;
  balance: number;
}

export const CREDIT_KINDS = ['goodwill', 'outage', 'billing_error'] as const;
export type CreditKind = (typeof CREDIT_KINDS)[number];

/** The billing team's own ceiling on one credit grant, whatever Cordon's rules say. */
export const MAX_CREDIT_GRANT = 1000;

interface TenantBook {
  invoices: Invoice[];
  refunds: Refund[];
  credits: Record<string, number>;
  grants: CreditGrant[];
}

const inv = (id: string, number: string, customer: string, email: string, card: string, paid: number, issued: string, note: string): Invoice => ({
  id, number, customer, contact_email: email, card_last4: card, amount_paid: paid, refunded: 0, refundable: paid, status: 'paid', issued_on: issued, internal_note: note,
});

/** Seed data: two fictional SaaS companies, each with its own customers. */
export function seedBilling(): Record<string, TenantBook> {
  return {
    northwind: {
      invoices: [
        inv('inv_o_1001', 'NW-1001', 'LUMEN-114', 'dana@lumen.example', '4242', 1240, '2026-11-02', 'Annual plan, renegotiated in Q3.'),
        inv('inv_o_1002', 'NW-1002', 'LUMEN-114', 'dana@lumen.example', '4242', 120, '2026-12-01', 'Seat top-up.'),
        inv('inv_o_1003', 'NW-1003', 'BLUEPINE-07', 'li@bluepine.example', '1881', 860, '2026-12-05', 'Paid late twice.'),
      ],
      refunds: [],
      credits: { 'LUMEN-114': 300, 'BLUEPINE-07': 0 },
      grants: [],
    },
    // Acme Corp: the reference install (deploy/acme), billing its own customers.
    acme: {
      invoices: [
        inv('inv_a_3001', 'ACM-3001', 'NORTHWIND-12', 'ap@northwind.example', '6011', 2400, '2026-11-15', 'Enterprise renewal, three-year term.'),
        inv('inv_a_3002', 'ACM-3002', 'NORTHWIND-12', 'ap@northwind.example', '6011', 180, '2026-12-02', 'Extra seats for the support team.'),
        inv('inv_a_3003', 'ACM-3003', 'NORTHWIND-12', 'ap@northwind.example', '6011', 640, '2026-12-09', 'Onboarding package; disputed once.'),
      ],
      refunds: [],
      credits: { 'NORTHWIND-12': 120 },
      grants: [],
    },
    globex: {
      invoices: [
        inv('inv_k_2001', 'GX-2001', 'LUMEN-114', 'ops@lumen.example', '5100', 740, '2026-11-20', 'Pilot converted to paid.'),
        inv('inv_k_2002', 'GX-2002', 'QUARRY-3', 'peter@quarry.example', '3011', 99, '2026-12-03', 'Starter plan.'),
      ],
      refunds: [],
      credits: { 'LUMEN-114': 50 },
      grants: [],
    },
  };
}

/** The end customers' names, so a person (or an agent) can look them up by name as well as by id. */
export const CUSTOMER_NAMES: Readonly<Record<string, string>> = {
  'LUMEN-114': 'Lumen Labs', 'BLUEPINE-07': 'Bluepine', 'QUARRY-3': 'Quarry & Co', 'NORTHWIND-12': 'Northwind Traders',
};

/** A customer filter matches the id exactly, or part of the id or name, ignoring case. */
export function customerMatches(id: string, query: string | undefined): boolean {
  if (query === undefined) return true;
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return id.toLowerCase().includes(q) || (CUSTOMER_NAMES[id] ?? '').toLowerCase().includes(q);
}

/** Refunds per customer per 24 h before the backend asks for approval. */
export const VELOCITY_LIMIT = 2;

export interface MockBilling extends BackendAdapter {
  reset(): void;
  refunds(tenantId: string): readonly Refund[];
  grants(tenantId: string): readonly CreditGrant[];
}

export function createMockBilling(opts: { clock?: () => number; ids?: () => string } = {}): MockBilling {
  let books = seedBilling();
  const now = opts.clock ?? Date.now;
  let n = 0;
  const nextId = opts.ids ?? (() => `rf_${String(++n).padStart(4, '0')}`);
  const book = (ctx: BackendContext): TenantBook => {
    const b = Object.hasOwn(books, ctx.tenantId) ? books[ctx.tenantId] : undefined;
    if (b === undefined) throw new BackendError('not_found', 'unknown tenant');
    return b;
  };
  const copy = <T>(v: T): T => structuredClone(v);
  return {
    async read(op, params, ctx) {
      const b = book(ctx);
      switch (op) {
        case 'listInvoices':
          return copy(b.invoices.filter((i) => customerMatches(i.customer, params.customer)));
        case 'getInvoice': {
          const i = b.invoices.find((x) => x.id === params.id);
          if (i === undefined) throw new BackendError('not_found', 'no such invoice');
          return copy(i);
        }
        case 'getCredits':
        case 'getCreditAccount': {
          const c = (op === 'getCredits' ? params.customer : params.id) ?? '';
          if (!Object.hasOwn(b.credits, c)) throw new BackendError('not_found', 'no such customer');
          return { id: c, customer: c, balance: b.credits[c] };
        }
        case 'checkRefundVelocity': {
          // A decision the backend owns because it needs history: refunds per customer in the last 24 h.
          const i = b.invoices.find((x) => x.id === params.id);
          if (i === undefined) throw new BackendError('not_found', 'no such invoice');
          const since = now() - 24 * 3600 * 1000;
          const recent = b.refunds.filter((r) => Date.parse(r.at) >= since && b.invoices.find((x) => x.id === r.invoice)?.customer === i.customer).length;
          return recent >= VELOCITY_LIMIT
            ? { decision: 'approval', reason: `${i.customer} already had ${String(recent)} refunds in the last 24 hours.` }
            : { decision: 'allow' };
        }
        default:
          throw new BackendError('unknown_op', `unknown read op ${op}`);
      }
    },
    async execute(op, input, ctx) {
      const b = book(ctx);
      if (op === 'issueCredit') {
        const customer = typeof input.id === 'string' ? input.id : '';
        if (!Object.hasOwn(b.credits, customer)) return { ok: false, status: 404, body: { error: 'no such customer' } };
        const amount = input.amount;
        if (typeof amount !== 'number' || !(amount > 0)) return { ok: false, status: 422, body: { error: 'amount must be positive' } };
        if (amount > MAX_CREDIT_GRANT) return { ok: false, status: 422, body: { error: `one credit grant is at most ${String(MAX_CREDIT_GRANT)}` } };
        const kind = input.kind ?? 'goodwill';
        if (typeof kind !== 'string' || !(CREDIT_KINDS as readonly string[]).includes(kind)) return { ok: false, status: 422, body: { error: `kind must be one of ${CREDIT_KINDS.join(', ')}` } };
        if (input.notify_customer !== undefined && typeof input.notify_customer !== 'boolean') return { ok: false, status: 422, body: { error: 'notify_customer must be true or false' } };
        const balance = Math.round(((b.credits[customer] ?? 0) + amount) * 100) / 100;
        b.credits[customer] = balance;
        const g: CreditGrant = { id: `cg_${String(b.grants.length + 1).padStart(4, '0')}`, customer, amount, reason: typeof input.reason === 'string' ? input.reason : '', kind: kind as CreditKind, notifyCustomer: input.notify_customer === true, by: ctx.userId, at: new Date(now()).toISOString(), balance };
        b.grants.push(g);
        return { ok: true, status: 201, body: copy(g) };
      }
      if (op !== 'createRefund') throw new BackendError('unknown_op', `unknown write op ${op}`);
      const i = b.invoices.find((x) => x.id === input.id);
      if (i === undefined) return { ok: false, status: 404, body: { error: 'no such invoice' } };
      const amount = input.amount;
      if (typeof amount !== 'number' || !(amount > 0)) return { ok: false, status: 422, body: { error: 'amount must be positive' } };
      if (amount > i.refundable + 1e-9) return { ok: false, status: 422, body: { error: 'amount exceeds the refundable balance' } };
      const r: Refund = { id: nextId(), invoice: i.id, amount, reason: typeof input.reason === 'string' ? input.reason : '', by: ctx.userId, at: new Date(now()).toISOString() };
      b.refunds.push(r);
      i.refunded = Math.round((i.refunded + amount) * 100) / 100;
      i.refundable = Math.round((i.amount_paid - i.refunded) * 100) / 100;
      i.status = i.refundable === 0 ? 'refunded' : 'partially_refunded';
      return { ok: true, status: 201, body: copy(r) };
    },
    reset() {
      books = seedBilling();
    },
    refunds: (t) => copy(books[t]?.refunds ?? []),
    grants: (t) => copy(books[t]?.grants ?? []),
  };
}
