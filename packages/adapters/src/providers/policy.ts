// Policy providers: the demo's role map, a webhook the company runs, and OPA's Data API. Anything but a
// clear allow denies: non-200, timeout, network error or a payload without a boolean `allow`.
import type { AuthAdapter } from '../types';
import { postJson, requireUrl } from './http';
import { DEFAULT_PROVIDER_TIMEOUT_MS, type PolicyDecision, type PolicyProvider, type PolicyRequest } from './types';

const UNREACHABLE: PolicyDecision = { allow: false, reason: 'The policy service is not answering, so this is denied.', ruleCode: 'policy-unavailable' };

const readDecision = (raw: unknown, action: string): PolicyDecision => {
  const r = raw as { allow?: unknown; reason?: unknown; ruleCode?: unknown } | null;
  if (typeof r !== 'object' || r === null || typeof r.allow !== 'boolean') return { allow: false, reason: 'The policy service gave an answer Cordon cannot read, so this is denied.', ruleCode: 'policy-malformed' };
  const reason = typeof r.reason === 'string' ? r.reason.slice(0, 300) : r.allow ? undefined : `Your organisation's policy does not grant ${action}.`;
  const ruleCode = typeof r.ruleCode === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(r.ruleCode) ? r.ruleCode : undefined;
  return { allow: r.allow, ...(reason === undefined ? {} : { reason }), ...(ruleCode === undefined ? {} : { ruleCode }) };
};

/** The demo: the mocked company's live role assignments and role → permission map, as today. */
export function createDemoPolicyProvider(auth: Pick<AuthAdapter, 'check'>): PolicyProvider {
  return {
    async authorize(req) {
      try {
        return await auth.check({ tenantId: req.tenantId, userId: req.subject.id, roles: req.subject.roles, attributes: req.subject.claims }, req.action, req.resource);
      } catch {
        return UNREACHABLE;
      }
    },
  };
}

export interface WebhookPolicyOptions {
  /** POST { subject, tenantId, action, resource, context } → { allow, reason?, ruleCode? }. */
  readonly url: string;
  /** Signs the exact body with HMAC-SHA256 in X-Cordon-Signature (sha256=<hex>). */
  readonly hmacSecret?: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

export function createWebhookPolicyProvider(o: WebhookPolicyOptions): PolicyProvider {
  const url = requireUrl(o.url, 'the policy webhook URL');
  const timeoutMs = o.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  return {
    async authorize(req) {
      try {
        const raw = await postJson({ url, timeoutMs, ...(o.hmacSecret === undefined ? {} : { hmacSecret: o.hmacSecret }), ...(o.fetch === undefined ? {} : { fetch: o.fetch }) }, body(req));
        return readDecision(raw, req.action);
      } catch {
        return UNREACHABLE;
      }
    },
  };
}

export interface OpaPolicyOptions {
  /** OPA's base URL, e.g. http://opa:8181. */
  readonly url: string;
  /** The rule to ask, e.g. `cordon/allow` → POST /v1/data/cordon/allow. */
  readonly policyPath?: string;
  readonly token?: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

/** OPA's Data API: { input: { subject, tenantId, action, resource, context } } → result true or { allow, reason }. */
export function createOpaPolicyProvider(o: OpaPolicyOptions): PolicyProvider {
  const path = (o.policyPath ?? 'cordon/allow').replace(/^\/+|\/+$/g, '');
  if (!/^[a-z][a-z0-9_]*(\/[a-z][a-z0-9_]*)*$/.test(path)) throw new Error(`not an OPA policy path: ${o.policyPath ?? ''}`);
  const url = new URL(`/v1/data/${path}`, requireUrl(o.url, 'the OPA URL')).href;
  const timeoutMs = o.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  return {
    async authorize(req) {
      try {
        const raw = (await postJson({ url, timeoutMs, ...(o.token === undefined ? {} : { bearer: o.token }), ...(o.fetch === undefined ? {} : { fetch: o.fetch }) }, { input: body(req) })) as { result?: unknown } | null;
        const result = raw?.result;
        return readDecision(typeof result === 'boolean' ? { allow: result } : result, req.action);
      } catch {
        return UNREACHABLE;
      }
    },
  };
}

const body = (req: PolicyRequest) => ({
  subject: { id: req.subject.id, roles: [...req.subject.roles], ...(req.subject.email === undefined ? {} : { email: req.subject.email }), claims: { ...req.subject.claims }, ...(req.subject.agent === undefined ? {} : { agent: req.subject.agent }) },
  tenantId: req.tenantId,
  action: req.action,
  resource: req.resource ?? null,
  context: req.context ?? {},
});
