// @vitest-environment happy-dom
// <CordonWidget> with a stand-in client: first render, a click through act(), a render after the
// change, and live mode re-rendering on a change event.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { UiPayload } from '@facet/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CordonActivityEntry, CordonApproval, CordonClient } from './client';
import { CordonActivity, CordonApprovals, CordonWidget, useCordonView } from './react';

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

describe('<CordonApprovals>', () => {
  const approval = (o: Partial<CordonApproval>): CordonApproval => ({
    id: 'a1', label: 'Refund', widget: 'invoices', recordId: 'inv_o_1001', recordName: 'NW-1001', input: { amount: 1240 },
    requestedBy: { userId: 'u-sam', name: 'Sam Reyes', agent: 'mcp_5Pua', agentName: 'Claude' }, requestedAt: '2026-12-22T00:00:00Z', expiresAt: '2026-12-23T00:00:00Z',
    approvers: ['finance_manager'], reason: 'Refunds over $500 need a finance manager.', status: 'pending', canDecide: true, ...o,
  });

  it('shows what waits for this person, approves it, and lists again on a change', async () => {
    let list = [approval({})];
    let fire: ((r: string) => void) | undefined;
    const client: CordonClient = {
      render: vi.fn(), act: vi.fn(),
      watch: vi.fn((fn: (r: string) => void) => { fire = fn; return () => undefined; }),
      approvals: vi.fn(async () => ({ ok: true as const, approvals: list })),
      decide: vi.fn(async () => { list = [approval({ status: 'executed' })]; return { outcome: 'executed' as const, reason: 'Done.', rule: 'manifest:invoices.refund#big-refund' }; }),
    };
    render(<CordonApprovals client={client} me="u-fiona" />);
    expect(await screen.findByText('Refund $1,240.00 on NW-1001')).toBeTruthy();
    expect(screen.getByText(/Asked by Sam Reyes through Claude/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(client.decide).toHaveBeenCalledWith('a1', 'approve'));
    expect(await screen.findByText('Refund $1,240.00 on NW-1001: approved and done.')).toBeTruthy();
    list = [approval({ id: 'a2', recordName: 'NW-1002', input: { amount: 600 } })];
    act(() => fire?.('approval'));
    expect(await screen.findByText('Refund $600.00 on NW-1002')).toBeTruthy();
  });

  it('shows the person their own request waiting on someone else, and nothing when nothing waits', async () => {
    const client = (approvals: CordonApproval[]): CordonClient => ({ render: vi.fn(), act: vi.fn(), watch: () => () => undefined, approvals: async () => ({ ok: true, approvals }) });
    const { container } = render(<CordonApprovals client={client([])} me="sam@northwind.example" />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
    cleanup();
    render(<CordonApprovals client={client([approval({ canDecide: false })])} me="u-sam" />);
    expect(await screen.findByText(/Waiting for a finance manager to approve/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('<CordonActivity>', () => {
  const entries: CordonActivityEntry[] = [
    { seq: 2, at: '2026-12-21T20:05:00Z', actor: { userId: 'u-sam', name: 'Sam Reyes', roles: ['support'], agent: 'mcp_5Pua', agentName: 'Claude' }, kind: 'action', widget: 'invoices', action: 'refund', recordId: 'inv_o_1001', outcome: 'pending_approval', rule: 'manifest:invoices.refund#big', reason: 'Refunds over $500 need a finance manager.', surface: 'mcp' },
    { seq: 1, at: '2026-12-21T20:04:00Z', actor: { userId: 'u-sam', name: 'Sam Reyes', roles: ['support'], agent: 'mcp_5Pua', agentName: 'Claude' }, kind: 'render', widget: 'invoices', outcome: 'rendered', rule: 'manifest:invoices', surface: 'mcp', snapshot: 'abc' },
  ];
  const withLog = (status = 200): CordonClient => ({
    render: vi.fn(), act: vi.fn(), watch: vi.fn(() => () => undefined),
    activity: vi.fn(async () => (status === 200
      ? { ok: true as const, page: { tenant: 'northwind', entries, total: 2, verify: { ok: true, count: 2 } } }
      : { ok: false as const, status, reason: 'You need cordon:audit.read.' })),
    seen: vi.fn(async () => ({ ok: true as const, entry: entries[1]!, payload: view(1240, true), purged: false })),
  });

  it('lists the company\'s log, says when an AI assistant acted, and opens a screen as the person saw it', async () => {
    const client = withLog();
    render(<CordonActivity client={client} title="Activity at Northwind" />);
    expect(await screen.findByText('Activity at Northwind')).toBeTruthy();
    expect(screen.getAllByTestId('cordon-activity-entry')).toHaveLength(2);
    expect(screen.getAllByText('Sam Reyes through Claude')).toHaveLength(2);
    expect(screen.getByText('waiting for approval')).toBeTruthy();
    expect(screen.getByTestId('cordon-activity-chain').textContent).toContain('verified');
    fireEvent.click(screen.getByTestId('cordon-activity-open'));
    const shown = await screen.findByTestId('cordon-activity-screen');
    expect(client.seen).toHaveBeenCalledWith(1);
    expect(shown.textContent).toContain('NW-1001');
    expect((screen.getByRole('button', { name: 'Refund' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows nothing to someone who may not read the log', async () => {
    const client = withLog(403);
    const { container } = render(<CordonActivity client={client} />);
    await waitFor(() => expect(client.activity).toHaveBeenCalled());
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });
});

describe('useCordonView (headless)', () => {
  function OwnTable({ client }: { client: CordonClient }) {
    const { state, act } = useCordonView(client, 'invoices', { customer: 'LUMEN-114' });
    if (state.status !== 'ready') return <p>Loading</p>;
    return (
      <ul>
        {state.rows.map((r) => (
          <li key={r.id}>
            <span>{String(r.values.number)} paid {String(r.values.amount_paid)}</span>
            {r.actions.some((a) => a.id === 'refund') && <button onClick={() => void act(r.id, 'refund', { amount: 240 })}>Give money back</button>}
          </li>
        ))}
      </ul>
    );
  }

  it('lets the company\'s own component draw the rows its way, and sends its click through Cordon', async () => {
    const { client, change } = fakeClient([view(1240, true), view(1000, false)]);
    render(<OwnTable client={client} />);
    expect(await screen.findByText('NW-1001 paid 1240')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Give money back' }));
    await waitFor(() => expect(client.act).toHaveBeenCalledWith('cap-1240', { amount: 240 }));
    expect(await screen.findByText('NW-1001 paid 1000')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Give money back' })).toBeNull();
    act(() => change('flags'));
    await waitFor(() => expect(client.render).toHaveBeenCalledTimes(3));
  });
});
