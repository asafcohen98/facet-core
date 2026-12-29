// The start-up rule behind record access: a read through a credential that reaches every customer's records
// (a service key, client credentials, none) must say which records are this person's, or Cordon does not start.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateManifest, loadManifest } from '@facet/manifest';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { apisFromEnv, assertRecordAccess, recordAccessProblems, type ApiReach } from './record-access';

const read = (p: string) => readFileSync(fileURLToPath(new URL(`../../../${p}`, import.meta.url)), 'utf8');
const billing = loadManifest(read('config/manifest.billing.yaml'));
const watchpost = loadManifest(read('apps/watchpost/cordon/manifest.yaml'));

const unscoped = loadManifest(`
version: 1
widgets:
  alerts:
    title: Alerts
    kind: table
    source: { op: listTeamAlerts, params: [teamId] }
    requires: { permission: alerts:read }
    fields: { title: { label: Title } }
  charges:
    title: Charges
    kind: table
    source: { op: payments.listCharges }
    requires: { permission: charges:read }
    access: { enforcedBy: backend }
    fields: { amount: { label: Amount } }
`);

const serviceKey: ApiReach[] = [{ auth: 'service-key', identity: true }, { name: 'payments', auth: 'service-key', identity: false }];

describe('which reads must say whose records they reach', () => {
  it('the shipped manifests pass behind a service key', () => {
    expect(recordAccessProblems(billing, serviceKey)).toEqual([]);
    expect(recordAccessProblems(watchpost, [{ auth: 'client-credentials', identity: false }])).toEqual([]);
  });

  it('a widget with no access behind a service key or client credentials is a problem; behind a per-person token it is not', () => {
    expect(recordAccessProblems(unscoped, serviceKey)).toEqual([
      expect.stringMatching(/^widgets\.alerts: reads the main API with a service key, which reaches every customer's records/),
      expect.stringMatching(/^widgets\.charges: access\.enforcedBy is backend, but the payments API is not told who asks/),
    ]);
    expect(recordAccessProblems(unscoped, [{ auth: 'client-credentials', identity: true }, { name: 'payments', auth: 'none', identity: true }])[0]).toMatch(/with client credentials/);
    expect(recordAccessProblems(unscoped, [{ auth: 'cordon-jwt', identity: true }, { name: 'payments', auth: 'cordon-jwt', identity: false }])).toEqual([]);
  });

  it('enforcedBy backend is accepted where the API is told who asks', () => {
    expect(recordAccessProblems(unscoped, [{ auth: 'cordon-jwt', identity: true }, { name: 'payments', auth: 'service-key', identity: true }])).toEqual([]);
  });

  it('reads the APIs from the environment, as the proxy does', () => {
    expect(apisFromEnv({ CORDON_BACKEND_AUTH: 'client-credentials', CORDON_BACKEND_TOKEN_URL: 'https://idp.example/token', CORDON_BACKEND_CLIENT_ID: 'c', CORDON_BACKEND_CLIENT_SECRET: 's',
      CORDON_APIS: JSON.stringify([{ name: 'payments', url: 'https://pay.example', openapi: 'p.yaml', auth: { kind: 'service-key', key: 'k' } }]) }))
      .toEqual([{ auth: 'client-credentials', identity: true }, { name: 'payments', auth: 'service-key', identity: false }]);
  });
});

describe('at start-up', () => {
  it('refuses such a manifest, and only logs it with CORDON_RECORD_ACCESS=warn', () => {
    expect(() => assertRecordAccess({ CORDON_BACKEND_AUTH: 'service-key', CORDON_BACKEND_SERVICE_KEY: 'k' }, unscoped)).toThrow(/does not say which records each person may reach:\n- widgets\.alerts/);
    const lines: string[] = [];
    assertRecordAccess({ CORDON_BACKEND_AUTH: 'service-key', CORDON_BACKEND_SERVICE_KEY: 'k', CORDON_RECORD_ACCESS: 'warn' }, unscoped, (l) => lines.push(l));
    expect(lines[0]).toMatch(/starting anyway/);
    expect(() => assertRecordAccess({ CORDON_RECORD_ACCESS: 'off' }, unscoped)).toThrow(/enforce or warn/);
  });

  it('the shipped demo starts: the billing manifest behind the demo\'s service key', () => {
    expect(() => assertRecordAccess({ CORDON_BACKEND_AUTH: 'service-key' }, billing)).not.toThrow();
  });
});

describe('a drafted manifest', () => {
  it('scopes a list asked for by team to the person\'s own team, and lists the rest for the company to decide', () => {
    const wp = generateManifest(parse(read('apps/watchpost/openapi.yaml')));
    expect(loadManifest(wp.yaml).widgets.alerts?.access).toEqual({ params: { teamId: 'tenant' } });
    const bill = generateManifest(parse(read('apps/billing-api/openapi.yaml')));
    expect(bill.review.find((r) => r.path === 'access')?.message).toMatch(/^Say which records each person may reach in \d+ widgets/);
    expect(recordAccessProblems(loadManifest(bill.yaml), [{ auth: 'service-key', identity: true }]).length).toBeGreaterThan(0);
  });
});
