import { describe, expect, it } from 'vitest';
import { diffManifests, loadManifest, manifestOps, ManifestError, pickFields, readField, unflattenFields } from './index';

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

  it('accepts a choice with its options and a boolean, and rejects them half-specified', () => {
    const withInputs = (lines: string) => base.replace('          amount: { type: number, label: Amount, min: 0.01 }', `          amount: { type: number, label: Amount, min: 0.01 }\n${lines}`);
    const m = loadManifest(withInputs('          kind: { type: choice, label: Kind, options: [goodwill, outage] }\n          notify: { type: boolean, label: Notify, required: false }'));
    expect(m.widgets.invoices?.actions.refund?.input.kind).toEqual({ type: 'choice', label: 'Kind', required: true, options: ['goodwill', 'outage'] });
    expect(m.widgets.invoices?.actions.refund?.input.notify).toEqual({ type: 'boolean', label: 'Notify', required: false });
    expect(() => loadManifest(withInputs('          kind: { type: choice, label: Kind }'))).toThrow(ManifestError);
    expect(() => loadManifest(withInputs('          kind: { type: choice, label: Kind, options: [a, a] }'))).toThrow(ManifestError);
    expect(() => loadManifest(withInputs('          kind: { type: string, label: Kind, options: [a] }'))).toThrow(ManifestError);
    expect(() => loadManifest(withInputs('          notify: { type: boolean, label: Notify, max: 3 }'))).toThrow(ManifestError);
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

describe('diffManifests', () => {
  it('names every setting that changed, was added or was removed', () => {
    const next = base
      .replace('email: { label: Email, show: { roles: [support] }, otherwise: mask }', 'email: { label: Email, show: { roles: [support, finance_manager] }, otherwise: hide }')
      .replace('value: 500', 'value: 300')
      .replace('      amount_paid: { label: Paid, format: currency }\n', '');
    expect(diffManifests(loadManifest(base), loadManifest(next))).toEqual([
      { path: 'widgets.invoices.actions.refund.rules.big-refund.when.0.value', change: 'changed', from: 500, to: 300 },
      { path: 'widgets.invoices.fields.amount_paid', change: 'removed' },
      { path: 'widgets.invoices.fields.email.otherwise', change: 'changed', from: 'mask', to: 'hide' },
      { path: 'widgets.invoices.fields.email.show.roles', change: 'changed', from: ['support'], to: ['support', 'finance_manager'] },
    ]);
  });

  it('is empty for the same manifest written differently', () => {
    expect(diffManifests(loadManifest(base), loadManifest(`# a comment\n${base}`))).toEqual([]);
  });
});

describe('context entries', () => {
  const one = `version: 1
widgets:
  items:
    title: Items
    kind: table
    source: { op: listItems }
    fields: { name: { label: Name } }
`;
  it('loads a context entry and counts its op and flag', () => {
    const m = loadManifest(`${one}context:\n  shop:\n    label: Shop\n    source: { op: shop }\n    fields: [id, limits.channels]\n    requires: { flag: shop_ctx }\n    widgets: [items]\n`);
    expect(m.context.shop?.fields).toEqual(['id', 'limits.channels']);
    expect(manifestOps(m)).toContain('shop');
    expect(m.flags).toContain('shop_ctx');
    expect(loadManifest(one).context).toEqual({});
  });
  it('refuses a widget that does not exist, a field listed twice, and a path into the prototype', () => {
    expect(() => loadManifest(`${one}context:\n  shop:\n    label: Shop\n    source: { op: shop }\n    fields: [id, id]\n    widgets: [nope]\n`)).toThrow(/nope is not a widget[\s\S]*listed twice/);
    expect(() => loadManifest(`${one}context:\n  shop:\n    label: Shop\n    source: { op: shop }\n    fields: [a.__proto__.b]\n`)).toThrow(/dot path/);
  });
  it('pickFields keeps only plain values at the listed paths, through lists', () => {
    const v = { id: 1, secret: 's', limits: { channels: 2, plan: { name: 'pro' } }, tags: ['a', 'b'], nested: [{ x: 1, y: 2 }], obj: { a: 1 } };
    expect(pickFields(v, ['id', 'limits.channels', 'tags', 'nested.x', 'obj', 'missing'])).toEqual({ id: 1, limits: { channels: 2 }, tags: ['a', 'b'], nested: [{ x: 1 }] });
    expect(pickFields([{ id: 1, n: 2 }], ['id'])).toEqual([{ id: 1 }]);
    expect(pickFields({ limits: null }, ['limits.channels'])).toEqual({ limits: null });
  });
});

describe('fields inside a record', () => {
  it('readField passes only plain values, through lists, and unflattenFields puts them back', () => {
    const rec = { id: 1, address: { city: 'Austin', geo: { lat: 1 } }, zones: [{ name: 'US', channels: [{ id: 'C1' }, { id: 'C2' }] }, { name: 'CA', channels: [] }], tags: ['a', 'b'], none: null };
    expect(readField(rec, 'address.city')).toBe('Austin');
    expect(readField(rec, 'address.geo')).toBeUndefined();
    expect(readField(rec, 'zones[].name')).toEqual(['US', 'CA']);
    expect(readField(rec, 'zones[].channels[].id')).toEqual([['C1', 'C2'], []]);
    expect(readField(rec, 'tags[]')).toEqual(['a', 'b']);
    expect(readField(rec, 'none[]')).toBeNull();
    expect(readField(rec, 'address[]')).toBeUndefined();
    expect(unflattenFields({ 'address.city': 'Austin', 'zones[].name': ['US', 'CA'], 'zones[].channels[].id': [['C1', 'C2'], []], 'tags[]': ['a'] }))
      .toEqual({ address: { city: 'Austin' }, zones: [{ name: 'US', channels: [{ id: 'C1' }, { id: 'C2' }] }, { name: 'CA', channels: [] }], tags: ['a'] });
  });
  it('takes dot paths as field keys, and refuses one into the prototype', () => {
    const doc = (key: string) => `version: 1\nwidgets:\n  items:\n    title: Items\n    kind: table\n    source: { op: listItems }\n    fields: { "${key}": { label: X } }\n`;
    expect(Object.keys(loadManifest(doc('zones[].channels[].id')).widgets.items!.fields)).toEqual(['zones[].channels[].id']);
    expect(() => loadManifest(doc('a.__proto__.b'))).toThrow();
    expect(() => loadManifest(doc('a..b'))).toThrow();
  });
});
