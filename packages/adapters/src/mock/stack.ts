// The demo company's existing stack, mocked: its users and roles (as its IdP and policy engine hold
// them) and its feature flags. Two fictional tenants of a fictional billing product.
import type { MockUser } from './auth';

export const DEMO_TENANTS = [
  { id: 'orbitly', name: 'Orbitly' },
  { id: 'kestrel', name: 'Kestrel Labs' },
] as const;

export const DEMO_ROLES = ['viewer', 'support', 'finance_manager'] as const;

export const DEMO_USERS: readonly MockUser[] = [
  { id: 'vera@orbitly', name: 'Vera (Viewer)', tenantId: 'orbitly', roles: ['viewer'] },
  { id: 'sam@orbitly', name: 'Sam (Support)', tenantId: 'orbitly', roles: ['support'] },
  { id: 'fiona@orbitly', name: 'Fiona (Finance Manager)', tenantId: 'orbitly', roles: ['finance_manager'] },
  { id: 'kim@kestrel', name: 'Kim (Viewer)', tenantId: 'kestrel', roles: ['viewer'] },
  { id: 'kai@kestrel', name: 'Kai (Support)', tenantId: 'kestrel', roles: ['support'] },
  { id: 'kate@kestrel', name: 'Kate (Finance Manager)', tenantId: 'kestrel', roles: ['finance_manager'] },
];

export const DEMO_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  viewer: ['invoices:read'],
  support: ['invoices:read', 'refunds:create', 'credits:read', 'credits:issue'],
  // A finance manager may also read their own tenant's "what they saw" log in the admin console.
  finance_manager: ['invoices:read', 'refunds:create', 'credits:read', 'credits:issue', 'cordon:audit.read'],
};

/**
 * The people who run Cordon at the billing company (the SaaS vendor, not its tenants): both may
 * propose a manifest change and approve someone else's, never their own.
 */
export const DEMO_OPERATORS: readonly MockUser[] = [
  { id: 'ada@cordon-ops', name: 'Ada (Platform admin)', tenantId: 'cordon-ops', roles: ['manifest_admin'] },
  { id: 'lin@cordon-ops', name: 'Lin (Security admin)', tenantId: 'cordon-ops', roles: ['manifest_admin'] },
];
export const DEMO_OPERATOR_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  manifest_admin: ['cordon:manifest.propose', 'cordon:manifest.approve', 'cordon:audit.read.all'],
};

export const DEMO_FLAGS: Readonly<Record<string, Readonly<Record<string, boolean>>>> = {
  orbitly: { refunds_v2: true, credits_panel: true },
  kestrel: { refunds_v2: false, credits_panel: false },
};

/** How the proxy reaches the billing backend's existing REST endpoints. */
export const BILLING_REST_OPS = {
  listInvoices: { method: 'GET', path: '/invoices', query: ['customer'] },
  getInvoice: { method: 'GET', path: '/invoices/{id}' },
  getCredits: { method: 'GET', path: '/customers/{customer}/credits' },
  getCreditAccount: { method: 'GET', path: '/credit-accounts/{id}' },
  issueCredit: { method: 'POST', path: '/credit-accounts/{id}/grants', body: ['amount', 'reason'] },
  checkRefundVelocity: { method: 'GET', path: '/invoices/{id}/refund-check', query: ['amount'] },
  createRefund: { method: 'POST', path: '/invoices/{id}/refunds', body: ['amount', 'reason'] },
} as const;
