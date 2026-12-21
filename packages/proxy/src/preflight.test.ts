// The pre-flight check: it names what is missing, tests each connection, and never passes a demo setup.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { formatPreflight, preflight } from './preflight';

const manifestPath = fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url));
const openapiPath = fileURLToPath(new URL('../../../apps/billing-api/openapi.yaml', import.meta.url));
const answers = (status = 200, body: unknown = { keys: [{ kid: 'a' }] }): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
const silent: typeof fetch = (async () => { throw new Error('connect ECONNREFUSED'); }) as typeof fetch;

const company = {
  CORDON_IDENTITY_PROVIDER: 'oidc', CORDON_OIDC_ISSUER: 'https://idp.example', CORDON_OIDC_JWKS_URL: 'https://idp.example/jwks', CORDON_OIDC_AUDIENCE: 'cordon',
  CORDON_OIDC_FIXED_TENANT: 'acme', CORDON_POLICY_PROVIDER: 'opa', CORDON_OPA_URL: 'http://opa:8181', CORDON_FLAG_PROVIDER: 'http', CORDON_FLAGS_HTTP_URL: 'http://flags:8080/flags',
  FACET_MANIFEST: manifestPath, FACET_OPENAPI: openapiPath, CORDON_BACKEND_URL: 'http://billing:4200', FACET_STORE: 'postgres', DATABASE_URL: 'postgres://x', FACET_ALLOWED_ORIGINS: 'https://cordon.example',
};

describe('pre-flight check', () => {
  it('passes a complete company setup, testing each connection', async () => {
    const r = await preflight(company, { fetchImpl: answers(), readFile: (p) => readFileSync(p, 'utf8'), pingDatabase: async () => undefined });
    expect(r.filter((x) => x.status === 'fail')).toEqual([]);
    expect(r.map((x) => x.id)).toEqual(expect.arrayContaining(['mode', 'manifest', 'identity', 'policy', 'flags', 'backend', 'contract', 'store', 'keys', 'origins']));
    expect(formatPreflight(r)).toMatch(/Ready to start/);
  });

  it('fails the demo setup and names what is missing', async () => {
    const r = await preflight({});
    expect(r.find((x) => x.id === 'mode')?.status).toBe('fail');
    expect(r.find((x) => x.id === 'manifest')?.status).toBe('fail');
    expect(formatPreflight(r)).toMatch(/to fix before Cordon can start/);
    const partial = await preflight({ ...company, CORDON_OIDC_AUDIENCE: '' }, { fetchImpl: answers(), pingDatabase: async () => undefined });
    expect(partial.find((x) => x.id === 'identity')).toMatchObject({ status: 'fail', detail: 'Missing CORDON_OIDC_AUDIENCE.' });
  });

  it('reports services that do not answer, a database that is down, and a backend that misses operations', async () => {
    const r = await preflight(company, { fetchImpl: silent, pingDatabase: async () => { throw new Error('connection refused'); } });
    for (const id of ['identity', 'policy', 'flags', 'backend', 'store']) expect(r.find((x) => x.id === id)?.status).toBe('fail');
    expect(JSON.stringify(r)).not.toContain('postgres://x');
    const noOps = await preflight({ ...company, CORDON_BACKEND_OPS: '/nope.yaml' }, { fetchImpl: answers(), readFile: (p) => (p === '/nope.yaml' ? 'listInvoices: { method: GET, path: /invoices }' : readFileSync(p, 'utf8')), pingDatabase: async () => undefined });
    expect(noOps.find((x) => x.id === 'backend')?.status).toBe('fail');
  });
});
