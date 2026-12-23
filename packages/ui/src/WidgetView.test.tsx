import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiPayload } from '@facet/contract';
import { WidgetView } from './WidgetView';

afterEach(cleanup);

const payload: UiPayload = {
  version: 1, renderId: 'r1', widget: 'invoices', kind: 'table', title: 'Invoices',
  fields: [
    { key: 'number', label: 'Invoice', treatment: 'clear', format: 'text', toModel: true },
    { key: 'contact_email', label: 'Billing contact', treatment: 'masked', format: 'text', toModel: false },
    { key: 'amount_paid', label: 'Paid', treatment: 'clear', format: 'currency', toModel: true },
  ],
  rows: [{ id: 'inv_1', values: { number: 'NW-1001', contact_email: '••••••', amount_paid: 1240 }, actions: [
    { id: 'refund', label: 'Refund', capability: 'cap', expiresAt: '2026-12-21T09:01:30Z', inputs: [{ name: 'amount', label: 'Amount (USD)', type: 'number', required: true, max: 1240 }], notes: ["Refunds over $500 need a finance manager's approval."] },
  ] }],
  notices: ['Hidden for your role: Card.'],
};

describe('WidgetView', () => {
  it('shows redacted values as given and the notices', () => {
    render(<WidgetView payload={payload} onAct={vi.fn()} />);
    expect(screen.getByText('$1,240.00')).toBeTruthy();
    expect(screen.getByTitle('Masked for your role')).toBeTruthy();
    expect(screen.getByText('Hidden for your role: Card.')).toBeTruthy();
  });

  it('sends the capability with the typed input and shows the gate outcome', async () => {
    const onAct = vi.fn().mockResolvedValue({ outcome: 'pending_approval', reason: "Refunds over $500 need a finance manager's approval.", rule: 'manifest:invoices.refund#big-refund' });
    render(<WidgetView payload={payload} onAct={onAct} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refund' }));
    fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '740' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm refund' }));
    expect(await screen.findByText('Sent for approval')).toBeTruthy();
    expect(onAct.mock.calls[0]?.[1]).toEqual({ amount: 740 });
  });

  it('shows a choice as a picker and a boolean as a switch, and sends them typed', async () => {
    const credit: UiPayload = { ...payload, rows: [{ ...payload.rows[0]!, actions: [{
      id: 'issue_credit', label: 'Issue credit', capability: 'cap', expiresAt: '2026-12-21T09:01:30Z', notes: [],
      inputs: [
        { name: 'kind', label: 'Kind', type: 'choice', required: true, options: ['goodwill', 'billing_error'] },
        { name: 'notify_customer', label: 'Email the customer', type: 'boolean', required: false },
      ],
    }] }] };
    const onAct = vi.fn().mockResolvedValue({ outcome: 'executed', result: {} });
    render(<WidgetView payload={credit} onAct={onAct} />);
    fireEvent.click(screen.getByRole('button', { name: 'Issue credit' }));
    expect(screen.getByRole('option', { name: 'billing error' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'billing_error' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Email the customer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm issue credit' }));
    await screen.findByText('Done');
    expect(onAct.mock.calls[0]?.[1]).toEqual({ kind: 'billing_error', notify_customer: true });
  });
});
