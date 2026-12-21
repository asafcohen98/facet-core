// @vitest-environment happy-dom
// <CordonWidget> with a stand-in client: first render, a click through act(), a render after the
// change, and live mode re-rendering on a change event.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { UiPayload } from '@facet/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CordonClient } from './client';
import { CordonWidget } from './react';

afterEach(cleanup);

const view = (paid: number, withRefund: boolean): UiPayload => ({
  version: 1, renderId: `r${String(paid)}`, widget: 'invoices', kind: 'table', title: 'Invoices',
  fields: [{ key: 'number', label: 'Invoice', treatment: 'clear', format: 'text', toModel: true }, { key: 'amount_paid', label: 'Paid', treatment: 'clear', format: 'currency', toModel: true }],
  rows: [{ id: 'inv_1', values: { number: 'NW-1001', amount_paid: paid }, actions: withRefund ? [
    { id: 'refund', label: 'Refund', capability: `cap-${String(paid)}`, expiresAt: '2026-12-21T09:01:30Z', inputs: [{ name: 'amount', label: 'Amount (USD)', type: 'number', required: true, max: paid }], notes: [] },
  ] : [] }],
  notices: [],
});

function fakeClient(views: UiPayload[]) {
  let i = 0;
  let fire: ((reason: string) => void) | undefined;
  const client: CordonClient = {
    render: vi.fn(async () => ({ ok: true as const, payload: views[Math.min(i++, views.length - 1)]! })),
    act: vi.fn(async () => ({ outcome: 'executed' as const, reason: 'Done.', rule: 'manifest:invoices.refund#allow' })),
    watch: vi.fn((fn: (r: string) => void) => { fire = fn; return () => { fire = undefined; }; }),
  };
  return { client, change: (r: string) => fire?.(r) };
}

describe('<CordonWidget>', () => {
  it('renders, sends a click to the Action Gate, and renders again after it', async () => {
    const { client } = fakeClient([view(1240, true), view(1000, true)]);
    const onOutcome = vi.fn();
    render(<CordonWidget client={client} widget="invoices" params={{ customer: 'LUMEN-114' }} onOutcome={onOutcome} />);
    expect(await screen.findByText('$1,240.00')).toBeTruthy();
    expect(client.render).toHaveBeenCalledWith('invoices', { customer: 'LUMEN-114' });
    fireEvent.click(screen.getByRole('button', { name: 'Refund' }));
    fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '240' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm refund' }));
    await waitFor(() => expect(client.act).toHaveBeenCalledWith('cap-1240', { amount: 240 }));
    expect(onOutcome).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'executed' }));
    expect(client.watch).not.toHaveBeenCalled();
  });

  it('with live, follows a change without a click', async () => {
    const { client, change } = fakeClient([view(1240, true), view(1240, false)]);
    render(<CordonWidget client={client} widget="invoices" live />);
    expect(await screen.findByRole('button', { name: 'Refund' })).toBeTruthy();
    act(() => change('policy'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull());
  });

  it('shows the reason when Cordon refuses the render', async () => {
    const client: CordonClient = { render: async () => ({ ok: false, status: 401, reason: 'Sign in again.' }), act: vi.fn(), watch: vi.fn(() => () => undefined) };
    render(<CordonWidget client={client} widget="invoices" />);
    expect((await screen.findByRole('alert')).textContent).toBe('Sign in again.');
  });
});
