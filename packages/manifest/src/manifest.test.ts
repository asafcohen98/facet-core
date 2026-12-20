import { describe, expect, it } from 'vitest';
import { loadManifest, ManifestError } from './index';

const base = `
version: 1
widgets:
  invoices:
    title: Invoices
    kind: table
    source: { op: listInvoices, params: [customer] }
    lookup: { op: getInvoice }
    recordId: id
    requires: { permission: invoices:read }
    fields:
      number: { label: Invoice, toModel: true }
      email: { label: Email, show: { roles: [support] }, otherwise: mask }
      amount_paid: { label: Paid, format: currency }
    actions:
      refund:
        label: Refund
        execute: { op: createRefund }
        requires: { permission: refunds:create, flag: refunds_v2 }
        input:
          amount: { type: number, label: Amount, min: 0.01 }
        rules:
          - id: big-refund
            when:
              - { field: input.amount, op: gt, value: 500 }
              - { notRoles: [finance_manager] }
            decision: approval
            approvers: [finance_manager]
            reason: Refunds over $500 need a finance manager's approval.
          - id: velocity
            delegate: { op: checkRefundVelocity }
            approvers: [finance_manager]
        default: allow
`;

describe('loadManifest', () => {
  it('accepts a widget with fields, actions and rules, applying defaults', () => {
    const m = loadManifest(base);
    const w = m.widgets.invoices!;
    expect(w.fields.email).toMatchObject({ show: { roles: ['support'] }, otherwise: 'mask' });
    expect(w.fields.number).toMatchObject({ toModel: true, format: 'text' });
    expect(w.actions.refund!.rules[0]).toMatchObject({ decision: 'approval', approvers: ['finance_manager'] });
  });

  it('lists every flag and permission the manifest depends on', () => {
    const m = loadManifest(base);
    expect(m.flags).toEqual(['refunds_v2']);
  });

  it('accepts a delegate rule that hands the decision to a backend op', () => {
    const rules = loadManifest(base).widgets.invoices!.actions.refund!.rules;
    expect(rules[1]).toEqual({ id: 'velocity', delegate: { op: 'checkRefundVelocity' }, approvers: ['finance_manager'] });
  });

  it('rejects unknown keys anywhere (typos must not silently weaken policy)', () => {
    expect(() => loadManifest(base.replace('otherwise: mask', 'otherwize: mask'))).toThrow(ManifestError);
  });

  it('rejects an approval rule without approvers', () => {
    expect(() => loadManifest(base.replace('            approvers: [finance_manager]\n', ''))).toThrow(/approvers/);
  });

  it('rejects a rule that reads an input the action does not declare', () => {
    expect(() => loadManifest(base.replace('field: input.amount', 'field: input.total'))).toThrow(/input\.total/);
  });

  it('rejects YAML aliases and non-mapping documents', () => {
    expect(() => loadManifest('- a\n- b')).toThrow(ManifestError);
    expect(() => loadManifest('a: &x 1\nb: *x')).toThrow(ManifestError);
  });
});
