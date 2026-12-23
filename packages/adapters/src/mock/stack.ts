// The demo company's existing stack, mocked: its users and roles (as its IdP and policy engine hold
// them) and its feature flags. Two fictional tenants of a fictional billing product.
import type { MockUser } from './auth';

export const DEMO_TENANTS = [
  { id: 'northwind', name: 'Northwind Traders' },
  { id: 'globex', name: 'Globex' },
] as const;

export const DEMO_ROLES = ['viewer', 'support', 'finance_manager'] as const;

export const DEMO_USERS: readonly MockUser[] = [
  { id: 'vera@northwind', name: 'Vera (Viewer)', tenantId: 'northwind', roles: ['viewer'] },
  { id: 'sam@northwind', name: 'Sam (Support)', tenantId: 'northwind', roles: ['support'] },
  { id: 'fiona@northwind', name: 'Fiona (Finance Manager)', tenantId: 'northwind', roles: ['finance_manager'] },
  { id: 'kim@globex', name: 'Kim (Viewer)', tenantId: 'globex', roles: ['viewer'] },
  { id: 'kai@globex', name: 'Kai (Support)', tenantId: 'globex', roles: ['support'] },
  { id: 'kate@globex', name: 'Kate (Finance Manager)', tenantId: 'globex', roles: ['finance_manager'] },
];

export const DEMO_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  viewer: ['invoices:read'],
  support: ['invoices:read', 'refunds:create', 'credits:read', 'credits:issue'],
  // A finance manager may also read their own tenant's "what they saw" log in the admin console.
  finance_manager: ['invoices:read', 'refunds:create', 'credits:read', 'credits:issue', 'cordon:audit.read'],
};

/**
 * The people who run Cordon at the billing company (the SaaS vendor, not its tenants): both may
 * propose a manifest change and approve someone else's, never their own. They see each customer's
 * counts, not its log: a customer's own finance manager reads that, in the vendor's app.
 */
export const DEMO_OPERATORS: readonly MockUser[] = [
  { id: 'ada@acme', name: 'Ada (Platform admin)', tenantId: 'acme', roles: ['manifest_admin'] },
  { id: 'lin@acme', name: 'Lin (Security admin)', tenantId: 'acme', roles: ['manifest_admin'] },
];
export const DEMO_OPERATOR_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  manifest_admin: ['cordon:manifest.propose', 'cordon:manifest.approve', 'cordon:usage.read.all'],
};

export const DEMO_FLAGS: Readonly<Record<string, Readonly<Record<string, boolean>>>> = {
  northwind: { refunds_v2: true, credits_panel: true },
  globex: { refunds_v2: false, credits_panel: false },
};

/** How the proxy reaches the billing backend's existing REST endpoints. */
export const BILLING_REST_OPS = {
  listInvoices: { method: 'GET', path: '/invoices', query: ['customer'] },
  getInvoice: { method: 'GET', path: '/invoices/{id}' },
  getCredits: { method: 'GET', path: '/customers/{customer}/credits' },
  getCreditAccount: { method: 'GET', path: '/credit-accounts/{id}' },
  issueCredit: { method: 'POST', path: '/credit-accounts/{id}/grants', body: ['amount', 'reason', 'kind', 'notify_customer'] },
  checkRefundVelocity: { method: 'GET', path: '/invoices/{id}/refund-check', query: ['amount'] },
  createRefund: { method: 'POST', path: '/invoices/{id}/refunds', body: ['amount', 'reason'] },
} as const;
