import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { HostsTable, LIBRARY_VERSION } from './index';
import { FIXTURE_NOW, hostRows } from '../fixtures';

describe('Halvard UI 1.1.0 (scripted next release)', () => {
  const rows = hostRows.map(({ name, ...r }) => ({ ...r, label: name }));

  it('renders HostsTable rows from `label`', () => {
    expect(LIBRARY_VERSION).toBe('1.1.0');
    render(<HostsTable rows={rows} now={FIXTURE_NOW} />);
    const table = screen.getByRole('table', { name: 'Devices' });
    expect(within(table).getAllByRole('row')).toHaveLength(rows.length + 1);
    expect(within(table).getByText('acme-sql-01')).toBeTruthy();
  });

  it('keeps the same events', () => {
    const onRelease = vi.fn();
    render(<HostsTable rows={rows} now={FIXTURE_NOW} onRelease={onRelease} />);
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));
    expect(onRelease).toHaveBeenCalledWith('d2');
  });
});
