import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { generateManifest, label, loadManifest, snake } from './index';

const read = (p: string) => parse(readFileSync(new URL(p, import.meta.url), 'utf8')) as unknown;
const billing = generateManifest(read('../../../apps/billing-api/openapi.yaml'));
const alerts = generateManifest(read('../fixtures/alerts.openapi.yaml'));

describe('manifest generator', () => {
  it('drafts a manifest that loads and passes the contract check, for both APIs', () => {
    expect(billing.check).toEqual([]);
    expect(alerts.check).toEqual([]);
    expect(Object.keys(loadManifest(billing.yaml).widgets)).toEqual(['invoices', 'credits']);
    expect(Object.keys(loadManifest(alerts.yaml).widgets)).toEqual(['alerts']);
  });

  it('finds lists, lookups, details, actions under a record, and the backend decision endpoint', () => {
    const m = loadManifest(billing.yaml);
    expect(m.widgets.invoices).toMatchObject({ kind: 'table', source: { op: 'listInvoices', params: ['customer'] }, lookup: { op: 'getInvoice' } });
    expect(m.widgets.credits).toMatchObject({ kind: 'detail', source: { op: 'getCredits', params: ['customer'] }, lookup: { op: 'getCreditAccount' } });
    expect(m.widgets.invoices?.actions.create_refund?.rules).toEqual([{ id: 'check-refund-velocity', delegate: { op: 'checkRefundVelocity' }, approvers: ['admin'] }]);
    expect(m.widgets.credits?.actions.issue_credit?.input.amount).toMatchObject({ type: 'number', max: 1000 });
  });

  it('starts safe: sensitive fields restricted, little reaches the model, every action gated and approved for agents', () => {
    const w = loadManifest(alerts.yaml).widgets.alerts!;
    expect(w.fields.assignee_email).toMatchObject({ show: { roles: ['admin'] }, otherwise: 'mask', toModel: false });
    expect(w.fields.source_ip).toMatchObject({ otherwise: 'hide' });
    expect(Object.entries(w.fields).filter(([, f]) => f.toModel).map(([k]) => k)).toEqual(['title', 'severity', 'status']);
    expect(w.withheld).toEqual(['raw_event', 'tags']);
    expect(w.actions.resolve_alert).toMatchObject({ requires: { permission: 'alerts:resolve_alert' }, agents: 'approval', approvers: ['admin'] });
    expect(w.actions.delete_alert).toMatchObject({ default: 'approval', agents: 'never' });
  });

  it('says what it left out and what a person must decide', () => {
    expect(alerts.skipped.map((s) => s.path)).toEqual(['suppressAlert', 'health']);
    expect(alerts.review.some((r) => r.message.includes('pageToken'))).toBe(true);
    expect(billing.review.some((r) => r.message.includes('record.refundable'))).toBe(true);
    expect(billing.yaml.startsWith('# Draft manifest')).toBe(true);
  });

  it('names things the way the manifest wants them', () => {
    expect(snake('createRefund')).toBe('create_refund');
    expect(snake('alert-id')).toBe('alert_id');
    expect(label('source_ip')).toBe('Source IP');
  });

  it('refuses a file that is not OpenAPI', () => {
    expect(() => generateManifest({ hello: 'world' })).toThrow(/not an OpenAPI/);
  });
});
