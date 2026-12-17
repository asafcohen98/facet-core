import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { tokenSets } from '@facet/tokens';
import { ApprovalInbox, type ApprovalView } from './ApprovalInbox';
import { AuditTrail } from './AuditTrail';
import { FacetThemeProvider } from './theme';

const wrap = (ui: ReactNode) => render(<FacetThemeProvider tokens={tokenSets.facet}><div data-testid="root">{ui}</div></FacetThemeProvider>);
const NOW = Date.parse('2026-12-17T12:00:00Z');
const base: ApprovalView = {
  id: 'apr-1', label: 'Isolate host', operationId: 'isolateHost', pathParams: { id: 'hst_1' }, requestedBy: { userId: 'ana', role: 'analyst' },
  requestedAt: '2026-12-17T11:58:00Z', status: 'pending', approvers: ['soc-lead'], canDecide: true,
};

describe('ApprovalInbox', () => {
  it('offers Approve and Reject only to someone who may decide', () => {
    const onDecide = vi.fn();
    wrap(<ApprovalInbox approvals={[base, { ...base, id: 'apr-2', canDecide: false }]} onDecide={onDecide} now={NOW} />);
    const buttons = screen.getAllByRole('button', { name: 'Approve and run' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0] ?? document.body);
    expect(onDecide).toHaveBeenCalledWith('apr-1', 'approve');
    expect(screen.getByText('Waiting for an approver')).toBeTruthy();
  });
  it('shows who decided, and hostile text stays text', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    wrap(<ApprovalInbox approvals={[{ ...base, status: 'executed', canDecide: false, decidedBy: { userId: 'sam', role: 'soc-lead' }, decidedAt: '2026-12-17T11:59:00Z', note: hostile }]} now={NOW} />);
    const root = screen.getByTestId('root');
    expect(root.textContent).toContain('Approved by sam (soc-lead)');
    expect(root.textContent).toContain(hostile);
    expect(root.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('AuditTrail', () => {
  const entry = { seq: 1, at: '2026-12-17T11:00:00Z', actor: { type: 'user', id: 'ana', role: 'analyst' }, action: 'action.blocked', decision: 'block', rule: 'policy:halvard#revokeUserSessions:requesters', target: { operationId: 'revokeUserSessions', pathParams: { id: 'usr_1' } }, hash: 'f'.repeat(64) };
  it('shows a verified chain and each decision with its rule', () => {
    wrap(<AuditTrail verdict={{ ok: true, count: 1, head: 'f'.repeat(64) }} entries={[entry]} now={NOW} />);
    const root = screen.getByTestId('root');
    expect(root.querySelector('[data-chain="verified"]')).not.toBeNull();
    expect(root.textContent).toContain('policy:halvard#revokeUserSessions:requesters');
    expect(root.textContent).toContain('revokeUserSessions · usr_1');
  });
  it('says plainly where a chain breaks', () => {
    wrap(<AuditTrail verdict={{ ok: false, count: 5, brokenAt: 3, reason: 'entry content does not match its hash' }} entries={[]} />);
    expect(screen.getByTestId('root').querySelector('[data-chain="broken"]')?.textContent).toContain('Entry #3 does not verify');
  });
});
